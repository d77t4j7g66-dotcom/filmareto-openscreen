//! Segmentation du sujet webcam — le masque que `ps_main` consomme en `t3`.
//!
//! # Pourquoi l'EP CPU et pas le GPU
//!
//! Mesuré sur la cible (Radeon 610M intégré, cf.
//! `technical-documentation/engineering/webcam-segmentation.md`) : l'EP CPU coûte **+0,47 ms
//! par frame** au compositeur contre **+1,03 ms** pour DirectML, et — le point qui décide —
//! son coût **ne dépend pas de la résolution d'entrée**, là où celui de DirectML suit les
//! pixels. L'EP CPU à pleine résolution est donc moins cher que DirectML ne l'est jamais,
//! même à résolution réduite.
//!
//! Le vrai gain n'est pas la marge, il est architectural : pas de DirectML ⇒ pas de device
//! D3D12, pas de handle partagé, pas d'appariement de LUID d'adaptateur, pas de fence
//! inter-queue, et un seul chemin sur les trois plateformes au lieu de trois.
//!
//! # Le piège du nombre de threads
//!
//! Une session ONNX Runtime laissée par défaut prend tous les cœurs. Sur la machine de
//! mesure (4 cœurs) ça donne un **p95 de 24,9 ms** — une frame perdue à chaque fois que ça
//! tombe. `intra_op_num_threads = 2` est à 8 % du meilleur p10 avec moins de la moitié de la
//! traîne, et laisse deux cœurs au compositeur. La bonne valeur n'était pas la plus rapide.

use anyhow::{bail, Result};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// Résolution d'entrée du modèle vendorisé (`selfie_segmentation_landscape.onnx`).
///
/// Le graphe est entièrement convolutif, donc réductible — mais mesuré, ça ne sert à rien :
/// le coût de l'EP CPU est plat en résolution. Et 128x80 n'est pas livrable, la caméra en
/// plein écran agrandit le masque ~15x et les cheveux s'effondrent en rampe.
pub const MODEL_WIDTH: u32 = 256;
pub const MODEL_HEIGHT: u32 = 144;

/// The fewest input columns a placed picture may take, however thin the frame. Below one column the
/// rect would be narrower than a texel and the shader's clamp (half a texel in from each edge)
/// would have its minimum above its maximum.
const MIN_PICTURE_COLUMNS: f64 = 4.0;

/// Where a camera frame sits inside the 256x144 model input, as fractions of that input (origin
/// top-left, y down: the convention of `LayerCB::dst`).
///
/// The numbers live here and nowhere else. The capture draws the frame into this rect, and the
/// shader's mask lookup (`mask_uv` in `ps_main`) is handed the same four values through
/// `LayerCB::trail_a`, so the picture the model saw and the place its mask is read from cannot
/// drift apart.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ModelInputRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl ModelInputRect {
    /// The frame fills the whole input, as it always did.
    pub const FULL: ModelInputRect = ModelInputRect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };

    /// `[x, y, w, h]`, the layout of `LayerCB::dst` (capture) and `LayerCB::trail_a` (lookup).
    pub fn as_array(self) -> [f32; 4] {
        [self.x, self.y, self.w, self.h]
    }

    /// What the shader's lookup is handed (`LayerCB::trail_a`): the rect, or all zeros when the
    /// frame fills the input. Zeros make `ps_main` take the exact expression it always had for
    /// landscape, so those pictures never pass through the new maths at all.
    pub fn lookup_uniform(self) -> [f32; 4] {
        if self == Self::FULL {
            [0.0; 4]
        } else {
            self.as_array()
        }
    }

    /// Where a point of the frame (0..1 on both axes) lands in the model input, which is also
    /// where its mask value is read. `ps_main` repeats exactly this line (and then clamps the
    /// result half a mask texel inside the rect, which a point-sized test cannot see); the tests
    /// pin the line here.
    pub fn mask_uv(self, frame_uv: [f32; 2]) -> [f32; 2] {
        [self.x + frame_uv[0] * self.w, self.y + frame_uv[1] * self.h]
    }
}

/// Where a `frame_w` x `frame_h` camera frame goes inside the model input.
///
/// A picture taller than wide keeps its shape: its height fills the input and the width it earns
/// is centred, pillarboxed in black (what MediaPipe's own pipeline pads with). Squashed to 16:9 a
/// 1080x1920 frame reached the model about 3.2x too wide, and the mask it gave back was poor.
///
/// The width is snapped to a whole, even number of input columns, so that the picture's two edges
/// sit on texel boundaries with the same whole margin each side. 1080x1920 wants 81 columns, which
/// would leave 87.5 of margin: both edges in the middle of a texel, where the rasteriser's
/// centre-in-the-rect rule picks one texel more on one side, and where the lookup's half-texel
/// clamp lets the bars bleed into the picture. The price is under one column of aspect (82 for 81,
/// 1.2%), which the model does not see. Never fewer than `MIN_PICTURE_COLUMNS`.
///
/// Every other picture, 16:9 or not, keeps the full-frame mapping it always had: it fills the input
/// and is squashed if it must. That is deliberate and bit-identical, not an oversight; fitting a 4:3
/// camera too would change the mask of every one of them, which this change has no reason to do.
pub fn model_input_rect(frame_w: u32, frame_h: u32) -> ModelInputRect {
    if frame_w == 0 || frame_h <= frame_w {
        return ModelInputRect::FULL;
    }
    let wanted = MODEL_HEIGHT as f64 * frame_w as f64 / frame_h as f64;
    // Even, so (256 - columns) / 2 is whole. All of x, w below are then exact in binary.
    let columns = ((wanted / 2.0).round() * 2.0).max(MIN_PICTURE_COLUMNS);
    let margin = (MODEL_WIDTH as f64 - columns) / 2.0;
    ModelInputRect {
        x: (margin / MODEL_WIDTH as f64) as f32,
        y: 0.0,
        w: (columns / MODEL_WIDTH as f64) as f32,
        h: 1.0,
    }
}

/// Deux threads intra-op. Voir la note du module : le défaut prend toute la machine.
const INTRA_OP_THREADS: usize = 2;

/// La bibliothèque ONNX Runtime est-elle chargeable ?
///
/// `ort` est lié en `load-dynamic` et **panique** quand la bibliothèque manque —
/// `load_dynamic::init(&path).expect("Failed to load ONNX Runtime dylib")`, ort/src/lib.rs. Ce
/// n'est pas une erreur qu'on peut propager : sans ce garde, un build où le staging de la lib
/// n'a pas eu lieu ferait tomber le compositeur à la première frame avec un effet, au lieu de
/// dessiner la webcam telle quelle.
#[cfg(feature = "segmentation")]
pub fn runtime_available() -> bool {
    // `ORT_DYLIB_PATH` est ce que l'app pose (`ensureOnnxRuntimeOnPath`) ; sans lui, ort ira
    // chercher un nom nu dans les chemins système, ce qui est le cas « pas installé ».
    match std::env::var_os("ORT_DYLIB_PATH") {
        Some(p) if Path::new(&p).is_file() => true,
        _ => false,
    }
}

#[cfg(not(feature = "segmentation"))]
pub fn runtime_available() -> bool {
    false
}

/// Segmenteur chargé, prêt à produire un masque par frame.
pub struct Segmenter {
    #[cfg(feature = "segmentation")]
    session: ort::session::Session,
    /// Réutilisé d'une frame à l'autre pour ne pas réallouer 110 Ko à 30 Hz.
    input_scratch: Vec<f32>,
    mask_scratch: Vec<u8>,
}

impl Segmenter {
    /// Charge le modèle ONNX. `model_path` est le `.onnx` vendorisé à côté des `.tflite`.
    #[cfg(feature = "segmentation")]
    pub fn load(model_path: &Path) -> Result<Self> {
        if !model_path.exists() {
            bail!("modèle de segmentation absent : {}", model_path.display());
        }
        if !runtime_available() {
            bail!(
                "bibliothèque ONNX Runtime introuvable (ORT_DYLIB_PATH={:?}) — l'effet reste éteint",
                std::env::var_os("ORT_DYLIB_PATH")
            );
        }
        // `ort::Error` est générique sur le type du builder, donc il ne satisfait pas les
        // bornes d'`anyhow::Context` — d'où le `map_err` explicite plutôt qu'un `?` direct.
        // Deuxième garde, pour le cas « le fichier est là mais ne se charge pas » (mauvaise
        // architecture, dépendance manquante) : ort panique là aussi, et une panique qui
        // traverse le thread de rendu tue la preview.
        let session = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            (|| -> ort::Result<ort::session::Session> {
            ort::session::Session::builder()?
                .with_intra_threads(INTRA_OP_THREADS)?
                // Un seul thread inter-op : le graphe est une chaîne, il n'y a rien à
                // paralléliser entre branches, et un pool de plus ne ferait que disputer les
                // cœurs au compositeur.
                .with_inter_threads(1)?
                .commit_from_file(model_path)
            })()
        }))
        .map_err(|_| anyhow::anyhow!("ONNX Runtime a paniqué au chargement — effet désactivé"))?
        .map_err(|e| anyhow::anyhow!("chargement de {} : {e}", model_path.display()))?;
        Ok(Self {
            session,
            input_scratch: vec![0.0; (MODEL_WIDTH * MODEL_HEIGHT * 3) as usize],
            mask_scratch: vec![0; (MODEL_WIDTH * MODEL_HEIGHT) as usize],
        })
    }

    #[cfg(not(feature = "segmentation"))]
    pub fn load(_model_path: &Path) -> Result<Self> {
        bail!("compilé sans la feature `segmentation`")
    }

    /// Produit le masque du sujet à partir d'une frame RGB8 déjà mise à l'échelle du modèle.
    ///
    /// `rgb` fait `MODEL_WIDTH * MODEL_HEIGHT * 3` octets, entrelacé R,G,B. Le retour fait
    /// `MODEL_WIDTH * MODEL_HEIGHT` octets, 0 = fond, 255 = sujet — exactement ce que
    /// `Compositor::set_webcam_mask` attend.
    ///
    /// Le redimensionnement n'est pas fait ici : l'appelant a déjà la frame sur le GPU et sait
    /// la réduire bien mieux qu'une boucle CPU.
    #[cfg(feature = "segmentation")]
    pub fn run(&mut self, rgb: &[u8]) -> Result<&[u8]> {
        let expected = (MODEL_WIDTH * MODEL_HEIGHT * 3) as usize;
        if rgb.len() != expected {
            bail!("frame de {} octets, {expected} attendus", rgb.len());
        }
        // Le modèle veut du 0..1 en NHWC — le même ordre que la frame entrelacée, donc une
        // simple division sans transposition.
        for (dst, &src) in self.input_scratch.iter_mut().zip(rgb.iter()) {
            *dst = src as f32 * (1.0 / 255.0);
        }

        // `TensorRef` emprunte le scratch au lieu de le copier : à 30 Hz, 442 Ko recopiés par
        // frame pour rien seraient exactement le genre de coût que cette conception évite.
        let shape = [1_i64, MODEL_HEIGHT as i64, MODEL_WIDTH as i64, 3];
        let input = ort::value::TensorRef::from_array_view((shape, self.input_scratch.as_slice()))
            .map_err(|e| anyhow::anyhow!("construction du tenseur d'entrée : {e}"))?;
        let outputs = self
            .session
            .run(ort::inputs!["input_1" => input])
            .map_err(|e| anyhow::anyhow!("inférence : {e}"))?;
        let (_, mask) = outputs["segment_back"]
            .try_extract_tensor::<f32>()
            .map_err(|e| anyhow::anyhow!("extraction du masque : {e}"))?;

        if mask.len() != self.mask_scratch.len() {
            bail!("masque de {} valeurs, {} attendues", mask.len(), self.mask_scratch.len());
        }
        // Déjà passé par une sigmoïde dans le graphe, donc borné 0..1 — le clamp ne protège
        // que d'un modèle regénéré différemment.
        for (dst, &src) in self.mask_scratch.iter_mut().zip(mask.iter()) {
            *dst = (src.clamp(0.0, 1.0) * 255.0) as u8;
        }
        Ok(&self.mask_scratch)
    }

    #[cfg(not(feature = "segmentation"))]
    pub fn run(&mut self, _rgb: &[u8]) -> Result<&[u8]> {
        bail!("compilé sans la feature `segmentation`")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Le chemin par défaut du modèle vendorisé, depuis la racine du dépôt.
    fn vendored_model() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../public/mediapipe/selfie_segmentation/selfie_segmentation_landscape.onnx")
    }

    /// Model-input pixels per frame pixel, along each axis, for a frame placed in `r`.
    fn scales(r: ModelInputRect, frame_w: u32, frame_h: u32) -> (f64, f64) {
        (
            r.w as f64 * MODEL_WIDTH as f64 / frame_w as f64,
            r.h as f64 * MODEL_HEIGHT as f64 / frame_h as f64,
        )
    }

    #[test]
    fn a_16_by_9_frame_fills_the_model_input_exactly_as_before() {
        assert_eq!(model_input_rect(1920, 1080), ModelInputRect::FULL);
        assert_eq!(model_input_rect(1280, 720), ModelInputRect::FULL);
        assert_eq!(ModelInputRect::FULL.as_array(), [0.0, 0.0, 1.0, 1.0]);
    }

    #[test]
    fn every_landscape_shape_keeps_the_full_frame_mapping() {
        // The model sees these squashed to 16:9 today. Changing that would change the output of
        // every landscape camera, so only a picture taller than wide leaves the old mapping.
        for (w, h) in [(1280, 960), (640, 480), (1440, 900), (2560, 1080), (1080, 1080), (1920, 1)] {
            assert_eq!(model_input_rect(w, h), ModelInputRect::FULL, "{w}x{h}");
        }
    }

    #[test]
    fn a_portrait_frame_is_centred_with_equal_margins_and_is_not_squashed() {
        let r = model_input_rect(1080, 1920);
        // 144 rows hold 1920 frame rows, so 1080 frame columns want 81 of the 256 input columns:
        // 87.5 columns of margin each side, both edges in the middle of a texel. The picture takes
        // 82 columns instead (87 of margin each side), 1.2% wider, so that its edges sit on texel
        // boundaries. All of these numbers are exact in binary.
        assert_eq!(r, ModelInputRect { x: 87.0 / 256.0, y: 0.0, w: 82.0 / 256.0, h: 1.0 });
        assert_eq!(r.x, 1.0 - (r.x + r.w), "equal margins left and right");
        let (sx, sy) = scales(r, 1080, 1920);
        assert!((sx - sy).abs() < sy * 0.013, "scale_x {sx} vs scale_y {sy}: more than one column off");
    }

    #[test]
    fn any_portrait_shape_is_centred_undistorted_and_inside_the_input() {
        for (w, h) in [(720, 1280), (1080, 1350), (480, 640), (1080, 1919), (9, 4000), (1079, 1080)] {
            let r = model_input_rect(w, h);
            // Undistorted to within one model column: the width is snapped to whole columns.
            let exact = (MODEL_HEIGHT as f64 * w as f64 / h as f64).max(MIN_PICTURE_COLUMNS);
            let got = r.w as f64 * MODEL_WIDTH as f64;
            assert!((got - exact).abs() <= 1.0, "{w}x{h}: {got} columns for {exact}");
            assert_eq!((r.y, r.h), (0.0, 1.0), "{w}x{h}: the height still fills the input");
            assert!(r.w > 0.0 && r.w < 1.0, "{w}x{h}: width {}", r.w);
            assert_eq!(r.x, 1.0 - r.x - r.w, "{w}x{h}: margins differ");
        }
    }

    /// The lookup clamps half a mask texel inside the rect and the rasteriser covers the texels
    /// whose centre is inside it, so both only agree when the rect's edges sit on texel
    /// boundaries. 1080x1920 wants 87.5 columns of margin, 1080x2340 wants 94.77: unsnapped, the
    /// bars bled into the picture's edge columns.
    #[test]
    fn the_placed_picture_sits_on_whole_model_columns() {
        for (w, h) in [
            (36, 64), (108, 234), (1080, 1920), (720, 1280), (1080, 2340), (1080, 1350),
            (480, 640), (1080, 1919), (1079, 1080), (9, 4000),
        ] {
            let r = model_input_rect(w, h);
            let (x, right) = (r.x as f64 * MODEL_WIDTH as f64, (r.x + r.w) as f64 * MODEL_WIDTH as f64);
            assert_eq!(x, x.round(), "{w}x{h}: left edge at column {x}");
            assert_eq!(right, right.round(), "{w}x{h}: right edge at column {right}");
        }
    }

    /// Thinner than one model column the rect would be narrower than a texel and the shader's
    /// clamp would have its minimum above its maximum. A frame that thin is not a camera, but it
    /// must not hand the GPU an undefined clamp.
    #[test]
    fn a_very_thin_frame_still_gets_a_few_columns() {
        for (w, h) in [(9, 4000), (1, 100_000), (1, 2)] {
            let r = model_input_rect(w, h);
            let columns = r.w as f64 * MODEL_WIDTH as f64;
            assert!(columns >= MIN_PICTURE_COLUMNS, "{w}x{h}: {columns} columns");
            assert_eq!(r.x, 1.0 - r.x - r.w, "{w}x{h}: margins differ");
        }
    }

    #[test]
    fn the_mask_lookup_of_the_frame_centre_is_the_input_centre_for_both_shapes() {
        for (w, h) in [(1920, 1080), (1080, 1920)] {
            assert_eq!(model_input_rect(w, h).mask_uv([0.5, 0.5]), [0.5, 0.5], "{w}x{h}");
        }
    }

    #[test]
    fn the_mask_lookup_maps_the_frame_corners_onto_the_placed_rect() {
        let r = model_input_rect(1080, 1920);
        assert_eq!(r.mask_uv([0.0, 0.0]), [r.x, 0.0]);
        assert_eq!(r.mask_uv([1.0, 1.0]), [r.x + r.w, 1.0]);
        // A landscape frame's corners are the input's: the lookup is the identity, bit for bit.
        let full = model_input_rect(1920, 1080);
        for uv in [[0.0, 0.0], [0.3, 0.7], [1.0, 1.0]] {
            assert_eq!(full.mask_uv(uv), uv);
        }
    }

    #[test]
    fn the_shader_is_told_nothing_for_a_frame_that_fills_the_input() {
        assert_eq!(model_input_rect(1920, 1080).lookup_uniform(), [0.0; 4]);
        assert_eq!(model_input_rect(640, 480).lookup_uniform(), [0.0; 4]);
        let r = model_input_rect(1080, 1920);
        assert_eq!(r.lookup_uniform(), r.as_array());
        assert!(r.lookup_uniform()[2] > 0.0, "the shader tells the two cases apart by the width");
    }

    #[test]
    fn a_frame_without_size_falls_back_to_the_full_mapping() {
        assert_eq!(model_input_rect(0, 1920), ModelInputRect::FULL);
        assert_eq!(model_input_rect(1080, 0), ModelInputRect::FULL);
        assert_eq!(model_input_rect(0, 0), ModelInputRect::FULL);
    }

    #[test]
    fn the_vendored_model_is_where_the_loader_expects_it() {
        // Ne charge pas le modèle (la feature peut être éteinte) : vérifie seulement que le
        // fichier que `load` ira chercher existe et n'est pas un pointeur LFS ou un tronçon.
        let path = vendored_model();
        let meta = std::fs::metadata(&path)
            .unwrap_or_else(|e| panic!("modèle introuvable en {} : {e}", path.display()));
        assert!(meta.len() > 100_000, "modèle suspicieusement petit : {} octets", meta.len());
    }


    #[cfg(feature = "segmentation")]
    #[test]
    fn a_missing_model_is_refused_before_the_runtime_is_even_touched() {
        // Ce test-ci tourne PARTOUT : le chemin est vérifié avant tout appel à ort, ce qui
        // est précisément la garantie qu'on veut (pas de panique sur une machine sans lib).
        let err = match Segmenter::load(Path::new("nexiste/pas.onnx")) {
            Ok(_) => panic!("un modèle inexistant ne doit pas charger"),
            Err(e) => e.to_string(),
        };
        assert!(err.contains("nexiste"), "message peu utile : {err}");
    }

    #[cfg(feature = "segmentation")]
    #[test]
    fn a_missing_runtime_is_an_error_not_a_panic() {
        if runtime_available() {
            eprintln!("ONNX Runtime présent — le cas « absent » n'est pas exerçable ici");
            return;
        }
        // Le modèle EXISTE, donc on va bien jusqu'au garde du runtime. Sans lui, ort
        // paniquerait et emporterait le thread de rendu.
        match Segmenter::load(&vendored_model()) {
            Ok(_) => panic!("chargement réussi sans bibliothèque ?"),
            Err(e) => assert!(
                e.to_string().contains("ONNX Runtime"),
                "l'erreur doit nommer la bibliothèque manquante : {e}"
            ),
        }
    }

    /// Les tests qui font tourner une vraie inférence n'ont de sens que là où la bibliothèque
    /// est installée. La CI macOS et Linux ne la stage pas encore, et un test rouge pour ça
    /// dirait quelque chose de faux sur le code.
    #[cfg(feature = "segmentation")]
    fn skip_without_runtime() -> bool {
        if runtime_available() {
            return false;
        }
        eprintln!("ONNX Runtime absent (ORT_DYLIB_PATH non posé) — test sauté");
        true
    }

    #[cfg(feature = "segmentation")]
    #[test]
    fn a_frame_of_the_wrong_size_is_refused_rather_than_read_out_of_bounds() {
        if skip_without_runtime() {
            return;
        }
        let mut seg = Segmenter::load(&vendored_model()).expect("chargement du modèle");
        let err = seg.run(&[0u8; 12]).unwrap_err().to_string();
        assert!(err.contains("attendus"), "message peu utile : {err}");
    }

    #[test]
    fn the_rate_limiter_admits_one_frame_per_interval() {
        let mut rl = RateLimiter::new(30);
        let t0 = Instant::now();
        assert!(rl.should_run(t0), "la première frame passe toujours");
        assert!(!rl.should_run(t0 + Duration::from_millis(10)), "10 ms < 33 ms");
        assert!(!rl.should_run(t0 + Duration::from_millis(33)), "juste sous l'intervalle");
        assert!(rl.should_run(t0 + Duration::from_millis(34)), "au-delà de l'intervalle");
        // Le pas repart du dernier passage accepté, pas du premier : sinon la cadence
        // dériverait vers le haut après chaque frame refusée.
        assert!(!rl.should_run(t0 + Duration::from_millis(40)));
        assert!(rl.should_run(t0 + Duration::from_millis(68)));
    }

    #[test]
    fn a_60_hz_render_loop_yields_about_30_inferences_per_second() {
        let mut rl = RateLimiter::new(30);
        let t0 = Instant::now();
        let admitted = (0..60)
            .filter(|i| rl.should_run(t0 + Duration::from_micros(16_667 * i)))
            .count();
        assert_eq!(admitted, 30, "60 frames rendues doivent donner 30 inférences");
    }

    #[cfg(feature = "segmentation")]
    #[test]
    fn the_worker_drops_stale_frames_rather_than_queueing_them() {
        if skip_without_runtime() {
            return;
        }
        use std::sync::atomic::{AtomicUsize, Ordering};

        let seen = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&seen);
        let worker = SegmentationWorker::spawn(
            Segmenter::load(&vendored_model()).expect("chargement du modèle"),
            move |mask, w, h| {
                assert_eq!(mask.len(), (w * h) as usize);
                counter.fetch_add(1, Ordering::SeqCst);
            },
        );

        // Cent frames déposées d'affilée : le worker en traite bien moins que cent, puisque
        // chaque dépôt écrase le précédent non consommé. La borne est large — le test pin le
        // fait qu'on écrase, pas un débit.
        let frame = vec![90u8; (MODEL_WIDTH * MODEL_HEIGHT * 3) as usize];
        for _ in 0..100 {
            worker.submit(&frame);
        }
        std::thread::sleep(Duration::from_millis(300));
        let done = seen.load(Ordering::SeqCst);
        assert!(done > 0, "le worker n'a rien traité");
        assert!(done < 100, "{done} inférences pour 100 dépôts : la file s'accumule");
    }

    #[cfg(feature = "segmentation")]
    #[test]
    fn segments_a_uniform_frame_without_panicking_and_returns_the_right_size() {
        if skip_without_runtime() {
            return;
        }
        let mut seg = Segmenter::load(&vendored_model()).expect("chargement du modèle");
        let frame = vec![128u8; (MODEL_WIDTH * MODEL_HEIGHT * 3) as usize];
        let mask = seg.run(&frame).expect("inférence");
        assert_eq!(mask.len(), (MODEL_WIDTH * MODEL_HEIGHT) as usize);
        // Un gris uniforme ne contient pas de sujet : le masque doit être massivement du
        // fond. C'est une borne large, pas une assertion de qualité — elle attrape un modèle
        // qui renverrait du bruit ou du plein.
        let subject = mask.iter().filter(|&&v| v > 128).count();
        assert!(
            subject * 10 < mask.len(),
            "{subject} pixels sujet sur {} pour une image unie",
            mask.len()
        );
    }
}

/// Cadence l'inférence : 30 Hz, pas la fréquence de rendu.
///
/// Une silhouette ne change pas de façon perceptible en 16 ms, et c'est le seul levier
/// mesuré qui divise le coût par deux sans toucher au modèle ni à sa précision. Le chemin
/// export tourne déjà à 30 Hz.
pub struct RateLimiter {
    interval: Duration,
    last: Option<Instant>,
}

impl RateLimiter {
    pub fn new(hz: u32) -> Self {
        Self { interval: Duration::from_secs_f64(1.0 / hz.max(1) as f64), last: None }
    }

    /// `true` si assez de temps s'est écoulé depuis le dernier passage. Prend `now` en
    /// paramètre plutôt que de lire l'horloge : c'est ce qui rend la cadence testable.
    pub fn should_run(&mut self, now: Instant) -> bool {
        match self.last {
            Some(prev) if now.duration_since(prev) < self.interval => false,
            _ => {
                self.last = Some(now);
                true
            }
        }
    }
}

/// Boîte d'échange à une place, qui écrase au lieu d'empiler.
///
/// Si l'inférence prend du retard, la bonne réponse est de sauter des frames, pas d'en
/// accumuler : un masque en retard de trois frames est pire qu'un masque sauté, et une file
/// qui grandit finit par manger la mémoire. `submit` remplace donc silencieusement une frame
/// non consommée.
struct Slot {
    frame: Mutex<Option<Vec<u8>>>,
    ready: Condvar,
    stop: Mutex<bool>,
}

/// Thread d'inférence : reçoit des frames RGB, publie des masques via un callback.
///
/// Le callback est appelé depuis le thread du worker, pas depuis celui du rendu — c'est
/// `Compositor::set_webcam_mask` qui est prévu pour ça, le device étant multithread-protected.
pub struct SegmentationWorker {
    slot: Arc<Slot>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl SegmentationWorker {
    /// Démarre le worker. `on_mask` reçoit le masque et ses dimensions à chaque inférence.
    pub fn spawn(
        mut segmenter: Segmenter,
        on_mask: impl Fn(&[u8], u32, u32) + Send + 'static,
    ) -> Self {
        let slot = Arc::new(Slot {
            frame: Mutex::new(None),
            ready: Condvar::new(),
            stop: Mutex::new(false),
        });
        let worker_slot = Arc::clone(&slot);
        let handle = std::thread::Builder::new()
            .name("openscreen-segmentation".into())
            .spawn(move || loop {
                let frame = {
                    let mut guard = worker_slot.frame.lock().unwrap();
                    while guard.is_none() {
                        if *worker_slot.stop.lock().unwrap() {
                            return;
                        }
                        let (g, timeout) = worker_slot
                            .ready
                            .wait_timeout(guard, Duration::from_millis(100))
                            .unwrap();
                        guard = g;
                        if timeout.timed_out() && guard.is_none() {
                            if *worker_slot.stop.lock().unwrap() {
                                return;
                            }
                        }
                    }
                    guard.take().expect("non vide, la boucle vient de le vérifier")
                };
                match segmenter.run(&frame) {
                    Ok(mask) => on_mask(mask, MODEL_WIDTH, MODEL_HEIGHT),
                    // Une frame ratée est sautée, pas fatale : le masque précédent reste
                    // affiché, ce qui vaut mieux qu'un effet qui clignote.
                    Err(e) => eprintln!("[segmentation] frame ignorée : {e}"),
                }
            })
            .expect("le thread de segmentation doit démarrer");
        Self { slot, handle: Some(handle) }
    }

    /// Dépose une frame à segmenter. Écrase celle qui attendait, s'il y en avait une.
    pub fn submit(&self, rgb: &[u8]) {
        let mut guard = self.slot.frame.lock().unwrap();
        *guard = Some(rgb.to_vec());
        self.slot.ready.notify_one();
    }
}

impl Drop for SegmentationWorker {
    fn drop(&mut self) {
        *self.slot.stop.lock().unwrap() = true;
        self.slot.ready.notify_all();
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}
