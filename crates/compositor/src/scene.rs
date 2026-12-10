//! Contrat de scène côté Rust — miroir exact de `SceneDescription` (TS, `src/native/sceneDescription.ts`).
//! L'app sérialise le document en JSON ; le natif le parse ici puis calcule la composition par frame,
//! ce qui **remplace le `timeline()` fixture** (placements A↔B + zoom codés en dur). Le natif possède
//! toute la maths par-frame (géométrie du layout, easing du zoom, application des effets) ; ce module
//! ne fait que le modèle de données + le parse. La conversion JS (camelCase) est gérée par serde.

use serde::Deserialize;

/// Un clip de la timeline (fichiers screen+webcam + fenêtre source). = `CompositorClipInput` (TS).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneClip {
    pub screen_path: String,
    pub webcam_path: String,
    pub source_start_sec: f64,
    pub source_end_sec: f64,
    /// temps source webcam = temps source screen − ceci.
    pub webcam_offset_sec: f64,
    /// Une source sans piste audio décodable garde sa durée via du silence natif.
    #[serde(default)]
    pub has_audio: bool,
    /// The face in this clip's camera picture over time, as `[t, x, y]`: `t` in this clip's source
    /// seconds (the time base of its zoom regions), `x` and `y` in 0..1 of the whole picture. A zoom
    /// in focus mode "face" reads it (`regions::face_at`). Absent: no track, the region's own point.
    #[serde(default)]
    pub face_track: Vec<[f32; 3]>,
    /// Quarts de tour horaires qui remettent à l'endroit l'image du fichier caméra (0, 90, 180,
    /// 270), en plus de la rotation du conteneur : une caméra posée sur le côté. Le décodeur
    /// tourne l'image une fois, et tout ce qui suit voit une image droite (côtés échangés pour
    /// 90 et 270). Absent : 0, comme dans toute scène écrite avant ce champ.
    #[serde(default)]
    pub webcam_rotation: u16,
    /// Idem pour le fichier du chemin écran. Une prise qui est elle-même la caméra (tête parlante,
    /// prise caméra seule) est décodée ici : sa rotation est celle-ci, pas `webcam_rotation`.
    #[serde(default)]
    pub screen_rotation: u16,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebcamPosition {
    pub cx: f32,
    pub cy: f32,
}

/// Placement de la webcam (preset + réglages).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneLayout {
    /// "picture-in-picture" | "dual-frame" | "vertical-stack" | "no-webcam".
    pub preset: String,
    /// échelle taille webcam (1 = défaut PiP du compositeur).
    pub webcam_size: f32,
    /// "rectangle" | "circle" | "square" | "rounded" — la forme RÉSOLUE par le layout, pas le
    /// réglage brut de l'utilisateur : seul le PiP honore le sélecteur de forme, les layouts en
    /// bloc découpent toujours un rectangle (côté app, cf. `computeCompositeLayout`).
    pub webcam_shape: String,
    pub webcam_mirror: bool,
    /// position normalisée (0..1) du centre webcam, ou None → défaut du preset.
    pub webcam_position: Option<WebcamPosition>,
    /// la webcam rétrécit pendant un zoom actif.
    pub webcam_reactive_zoom: bool,
    /// « Caméra sur l'écran » : le fond de la caméra n'est détouré que là où elle chevauche
    /// l'écran (au-dessus du bord bas de `screen_rect`) ; en dessous, elle reste telle que filmée.
    #[serde(default)]
    pub webcam_cutout_over_screen: bool,
    /// This moment's camera effect, when a segment's look decides it: see `install_layout`.
    #[serde(skip)]
    pub webcam_effect_mode: Option<String>,
    #[serde(skip)]
    pub webcam_blur: Option<f32>,
    /// Sous la caméra 3D en orbite, l'écran couvre toujours son slot et y est rogné (jamais de fond
    /// dans les angles, rien sur le padding). Absent : la carte penchée garde ses angles.
    #[serde(default)]
    pub camera_cover: bool,
    /// Picture-in-picture : où la caméra se range quand le pointeur s'approche de sa place
    /// (mêmes fractions du cadre que `webcam_rect`). Absent : la caméra ne bouge pas.
    #[serde(default)]
    pub webcam_dodge_rect: Option<SceneRect>,
    /// « Caméra sur l'écran » : la ligne (fraction de la hauteur du cadre) sous laquelle la caméra
    /// garde son fond. Absent : le bord bas de l'écran.
    #[serde(default)]
    pub webcam_cutout_line: Option<f32>,
    /// Opacité de l'ombre portée de la caméra, 0..1. Absent : 0,35.
    #[serde(default)]
    pub webcam_shadow: Option<f32>,
    /// The stroke around the camera, as a fraction of the frame's short side. Absent: none.
    #[serde(default)]
    pub webcam_border_frac: Option<f32>,
    /// The stroke's colour, "#rrggbb". Absent: white.
    #[serde(default)]
    pub webcam_border_color: Option<String>,
    /// Picture-in-picture : le coin ou le milieu de bord où la caméra est ancrée, à marge
    /// constante du bord (`WEBCAM_ANCHORS`, TS : "top-left", "top", …, "bottom-right"). Le
    /// rétrécissement du zoom réactif se fait vers lui (`anchor_fractions`). Absent : le centre.
    #[serde(default)]
    pub webcam_anchor: Option<String>,
    /// User-authored source crop for the camera. Absent keeps the full frame.
    #[serde(default)]
    pub webcam_crop: Option<SceneCrop>,
    /// Rect webcam résolu côté app (0..1 fractions du cadre de sortie), en PARITÉ EXACTE avec
    /// `computeCompositeLayout` (TS). Permet à TS et Rust de partager la même source de vérité :
    /// le natif ne dérive PLUS ses propres placements pour PiP/dual-frame/vertical-stack — il
    /// consomme ce rect directement et applique par-dessus les ajustements purement par-frame
    /// (`webcam_size_scale`, `reactive_scale`, Full Camera).
    ///
    /// `#[serde(default)]` : champ ajouté après coup ; les anciens JSON (et les tests) omettent
    /// ce champ, ce qui active le fallback `preset_placements` Rust historique (PiP codé en dur).
    #[serde(default)]
    pub webcam_rect: Option<SceneRect>,
    /// Rect ÉCRAN résolu côté app (mêmes fractions 0..1 du cadre de sortie que `webcam_rect`).
    /// Déjà paddé et déjà au ratio du crop — le natif le consomme TEL QUEL, sans `padding_scale`
    /// ni `fit_dst_to_aspect`. Sans lui, le natif gardait sa boîte écran codée en dur
    /// (`preset_placements`) tout en respectant la boîte caméra de l'app : les deux ne
    /// s'accordaient plus et la caméra du preset side-by-side sortait du cadre.
    ///
    /// `#[serde(default)]` : ancien payload / tests → None → fallback `preset_placements`.
    #[serde(default)]
    pub screen_rect: Option<SceneRect>,
    /// Rayon des coins de l'écran, en FRACTION du petit côté de sa propre boîte, quand le preset
    /// en impose un (les layouts en bloc encadrent écran et caméra à l'identique). None → slider
    /// Roundness. Une fraction, pas des px : cf. `SceneEffects::roundness_frac`.
    #[serde(default)]
    pub screen_radius_frac: Option<f32>,
    /// L'écran doit-il REMPLIR sa boîte quitte à être rogné (`object-fit: cover`) plutôt que d'y
    /// tenir en entier ? Vrai pour les layouts en bloc, dont la boîte écran est un slot au ratio
    /// arbitraire : c'est ce que `computeCompositeLayout` renvoie sous `screenCover` et que
    /// `frameRenderer` applique déjà côté web. Sans ce drapeau le natif étirait la source pour
    /// remplir le slot — d'autant plus visible sur un clip recadré, le crop éloignant encore le
    /// ratio de la source de celui du slot.
    ///
    /// Le slot MASQUE aussi l'écran : zoom et 3D y restent, rognés au lieu de déborder sur la
    /// caméra (`frame_geometry::ScreenMask`).
    ///
    /// `#[serde(default)]` : absent → `false` → comportement "contain" historique.
    #[serde(default)]
    pub screen_cover: bool,
    /// Remplissage du format : la boîte écran est la zone paddée entière, et la fenêtre que le
    /// `cover` y découpe SUIT le curseur lissé au lieu de rester centrée
    /// (`frame_geometry::follow_cover`). Sans effet si `screen_cover` est faux.
    ///
    /// `#[serde(default)]` : absent → `false` → fenêtre centrée, comme avant.
    #[serde(default)]
    pub screen_follow: bool,
    /// Où la fenêtre du remplissage se pose quand aucun pointeur ne la mène (0..1 dans
    /// l'enregistrement) : le visage d'une prise de caméra seule. Absent : au centre.
    #[serde(default)]
    pub screen_rest: Option<[f32; 2]>,
    /// Position choisie à la main pour le centre de la fenêtre du remplissage (0..1 dans
    /// l'enregistrement). Présente, elle remplace le curseur et le visage : la fenêtre reste là,
    /// bornée à l'enregistrement (`frame_geometry::follow_cover_uv_rect`). Sans effet si
    /// `screen_follow` est faux.
    ///
    /// `#[serde(default)]` : absent → `None` → automatique (curseur, puis visage), comme avant.
    #[serde(default)]
    pub screen_fixed: Option<[f32; 2]>,
    /// Un layout résolu PAR CLIP visible, aligné par index sur `Scene::clips` / `crop_by_clip`.
    /// Les champs scalaires ci-dessus sont ceux du PREMIER clip (repli pour un payload sans ce
    /// tableau, et valeur de départ tant qu'aucun clip n'est actif).
    ///
    /// Par clip parce que la FORME de la source écran l'est : un clip est un enregistrement
    /// d'écran + une caméra et un son optionnels, et rien n'impose à deux clips d'avoir été
    /// enregistrés à la même taille ni au même ratio. Le crop n'est qu'une manière de plus de
    /// faire varier cette forme — un 16:9 recadré en 9:16 doit se disposer exactement comme un
    /// enregistrement nativement en 9:16. À ne pas confondre avec le ratio de la SCÈNE, global.
    ///
    /// `for_clip_window` recopie l'entrée du clip composé dans les champs scalaires, si bien que
    /// `compose_frame` continue de lire un seul `layout` sans branche supplémentaire.
    #[serde(default)]
    pub layout_by_clip: Vec<Option<ResolvedClipLayout>>,
    /// Rayon des coins de la CAMÉRA, en fraction du petit côté de SA boîte — même règle que
    /// `screen_radius_frac`, issu du même appel `computeCompositeLayout`. C'est la seule façon
    /// que « le bloc encadre écran et caméra à l'identique » soit vrai : sans lui l'écran prenait
    /// le rayon de l'app pendant que la caméra gardait la table Rust indépendante
    /// (`min * 0.5 | 0.3 | 0.12`, non bornée), donc deux moitiés d'un même bloc arrondies par
    /// deux formules différentes.
    ///
    /// `#[serde(default)]` : ancien payload / tests → None → table Rust historique.
    #[serde(default)]
    pub webcam_radius_frac: Option<f32>,
    /// How far a scene has taken the camera to the full frame, eased (0..1). Set per frame by
    /// `Scene::with_scene_layout_at`, never read from the payload.
    #[serde(skip)]
    pub scene_full_camera: f32,
    /// The same, not eased: the corners dissolve on it, late in the move.
    #[serde(skip)]
    pub scene_full_camera_phase: f32,
}

impl SceneLayout {
    /// L'ancre de la caméra en fractions de sa boîte, par axe : 0, 0,5 ou 1, la part de la place
    /// libre qu'elle laisse d'un côté (`webcamAnchorFractions`, TS). Le centre sans ancre.
    pub fn webcam_anchor_fractions(&self) -> [f32; 2] {
        let Some(anchor) = self.webcam_anchor.as_deref() else { return [0.5, 0.5] };
        let side = |low: bool, high: bool| if low { 0.0 } else if high { 1.0 } else { 0.5 };
        [
            side(anchor.ends_with("left"), anchor.ends_with("right")),
            side(anchor.starts_with("top"), anchor.starts_with("bottom")),
        ]
    }
}

/// La moitié du layout qui dépend de la FORME de la source, résolue pour un clip.
/// Voir `SceneLayout::layout_by_clip`.
///
/// Les rayons sont des fractions du petit côté de LEUR boîte, exactement comme les champs
/// scalaires `screen_radius_frac`/`webcam_radius_frac` — aucune longueur ne traverse ce
/// contrat en pixels, par clip ou non.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedClipLayout {
    pub screen_rect: SceneRect,
    #[serde(default)]
    pub webcam_rect: Option<SceneRect>,
    #[serde(default)]
    pub webcam_dodge_rect: Option<SceneRect>,
    #[serde(default)]
    pub webcam_cutout_line: Option<f32>,
    #[serde(default)]
    pub screen_radius_frac: Option<f32>,
    #[serde(default)]
    pub webcam_radius_frac: Option<f32>,
    #[serde(default)]
    pub webcam_shape: Option<String>,
    #[serde(default)]
    pub screen_cover: bool,
    /// Each take has its own face to rest on (`SceneLayout::screen_rest`).
    #[serde(default)]
    pub screen_rest: Option<[f32; 2]>,
    /// This take's own hand-placed window (`SceneLayout::screen_fixed`). Absent: the scene's.
    #[serde(default)]
    pub screen_fixed: Option<[f32; 2]>,
    // What else a segment's own look can change. Absent: the scene's value stands.
    #[serde(default)]
    pub screen_shadow: Option<f32>,
    #[serde(default)]
    pub roundness_frac: Option<f32>,
    #[serde(default)]
    pub frame: Option<SceneFrame>,
    #[serde(default)]
    pub frame_theme: Option<SceneFrameTheme>,
    #[serde(default)]
    pub webcam_shadow: Option<f32>,
    #[serde(default)]
    pub webcam_mirror: Option<bool>,
    #[serde(default)]
    pub webcam_reactive_zoom: Option<bool>,
    #[serde(default)]
    pub webcam_crop: Option<SceneCrop>,
    /// "none" | "transparent" | "blur" | "custom", as in `SceneWebcamEffect::mode`.
    #[serde(default)]
    pub webcam_effect: Option<String>,
    #[serde(default)]
    pub webcam_blur: Option<f32>,
    #[serde(default)]
    pub webcam_cutout_over_screen: Option<bool>,
}

/// Rect normalisé 0..1 du cadre de sortie : x, y en haut-gauche ; width, height.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

fn lerp_f32(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

fn lerp_rect(a: SceneRect, b: SceneRect, t: f32) -> SceneRect {
    SceneRect {
        x: lerp_f32(a.x, b.x, t),
        y: lerp_f32(a.y, b.y, t),
        width: lerp_f32(a.width, b.width, t),
        height: lerp_f32(a.height, b.height, t),
    }
}

/// A camera that is absent from a scene is a zero-size rect, which says nothing about where: it
/// grows out of, or shrinks into, the centre of the rect at the other end of the move.
fn lerp_webcam(a: Option<SceneRect>, b: Option<SceneRect>, t: f32) -> Option<SceneRect> {
    let point_at_centre = |r: SceneRect| SceneRect {
        x: r.x + r.width * 0.5,
        y: r.y + r.height * 0.5,
        width: 0.0,
        height: 0.0,
    };
    match (a, b) {
        (Some(a), Some(b)) => {
            let from = if a.width <= 0.0 { point_at_centre(b) } else { a };
            let to = if b.width <= 0.0 { point_at_centre(a) } else { b };
            Some(lerp_rect(from, to, t))
        }
        (a, b) => {
            if t >= 0.5 {
                b
            } else {
                a
            }
        }
    }
}

/// The camera's crop glides from one layout's to the other's, so a camera framed differently
/// in two scenes moves between the framings instead of jumping at the middle of the move. A
/// layout without one (a screen-only scene) has nothing to glide from: the nearer one stands.
fn lerp_crop(a: Option<SceneCrop>, b: Option<SceneCrop>, t: f32) -> Option<SceneCrop> {
    match (a, b) {
        (Some(a), Some(b)) => {
            let centre = [0.5, 0.5];
            let pan = match (a.pan, b.pan) {
                (None, None) => None,
                (pa, pb) => {
                    let (pa, pb) = (pa.unwrap_or(centre), pb.unwrap_or(centre));
                    Some([lerp_f32(pa[0], pb[0], t), lerp_f32(pa[1], pb[1], t)])
                }
            };
            Some(SceneCrop {
                x: lerp_f32(a.x, b.x, t),
                y: lerp_f32(a.y, b.y, t),
                width: lerp_f32(a.width, b.width, t),
                height: lerp_f32(a.height, b.height, t),
                pan,
            })
        }
        (a, b) => {
            if t >= 0.5 {
                b
            } else {
                a
            }
        }
    }
}

fn lerp_option(a: Option<f32>, b: Option<f32>, t: f32) -> Option<f32> {
    match (a, b) {
        (Some(a), Some(b)) => Some(lerp_f32(a, b, t)),
        (a, b) => a.or(b),
    }
}

/// The in-between of two resolved layouts. `t` is 0 at `from` and 1 at `to`.
pub(crate) fn lerp_clip_layout(
    from: &ResolvedClipLayout,
    to: &ResolvedClipLayout,
    t: f32,
) -> ResolvedClipLayout {
    let nearer = if t >= 0.5 { to } else { from };
    ResolvedClipLayout {
        screen_rect: lerp_rect(from.screen_rect, to.screen_rect, t),
        webcam_rect: lerp_webcam(from.webcam_rect, to.webcam_rect, t),
        webcam_dodge_rect: nearer.webcam_dodge_rect,
        webcam_cutout_line: nearer.webcam_cutout_line,
        screen_radius_frac: lerp_option(from.screen_radius_frac, to.screen_radius_frac, t),
        webcam_radius_frac: lerp_option(from.webcam_radius_frac, to.webcam_radius_frac, t),
        webcam_shape: nearer.webcam_shape.clone(),
        screen_shadow: lerp_option(from.screen_shadow, to.screen_shadow, t),
        roundness_frac: lerp_option(from.roundness_frac, to.roundness_frac, t),
        frame: nearer.frame,
        frame_theme: nearer.frame_theme.clone(),
        webcam_shadow: lerp_option(from.webcam_shadow, to.webcam_shadow, t),
        webcam_mirror: nearer.webcam_mirror,
        webcam_reactive_zoom: nearer.webcam_reactive_zoom,
        webcam_crop: lerp_crop(from.webcam_crop, to.webcam_crop, t),
        webcam_effect: nearer.webcam_effect.clone(),
        webcam_blur: lerp_option(from.webcam_blur, to.webcam_blur, t),
        webcam_cutout_over_screen: nearer.webcam_cutout_over_screen,
        // A box at the footage's own shape looks the same covered or contained, so covering for
        // the whole move spares a jump at either end of it.
        screen_cover: if t <= 0.0 {
            from.screen_cover
        } else if t >= 1.0 {
            to.screen_cover
        } else {
            from.screen_cover || to.screen_cover
        },
        // Where the filled window sits belongs to the take being composed, which is `to`: a
        // hand-placed position is never eased into an Auto one (or the neighbour's) and lost.
        screen_rest: to.screen_rest,
        screen_fixed: to.screen_fixed,
    }
}

fn blur_amount<'de, D: serde::Deserializer<'de>>(d: D) -> Result<f32, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Blur {
        Switch(bool),
        Amount(f32),
    }
    Ok(match Blur::deserialize(d)? {
        Blur::Switch(on) => if on { 0.5 } else { 0.0 },
        Blur::Amount(a) => a.clamp(0.0, 1.0),
    })
}

/// Effets de cadre (padding, blur, ombre, coins, motion blur).
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneEffects {
    /// 0..1 inset supplémentaire de l'écran.
    pub padding: f32,
    /// 0..1 force du flou du fond, 0 = net (`background_blur_steps`). Un booléen se lit encore :
    /// `true` était l'unique force de l'ancien interrupteur, 0,5 aujourd'hui.
    #[serde(deserialize_with = "blur_amount")]
    pub blur: f32,
    /// 0..1 force de l'ombre.
    pub shadow: f32,
    /// Slider Roundness, en FRACTION du petit côté du cadre de sortie.
    ///
    /// Toute longueur qui traverse ce contrat est une fraction, jamais un nombre de pixels, et
    /// c'est porteur : le compositeur rastérise la preview dans un cadre contain-fitté petit et
    /// l'export à la pleine résolution, donc « un pixel » ne désigne pas la même chose des deux
    /// côtés de la frontière. Des valeurs absolues la traversaient et signifiaient en silence
    /// « px du render target » — d'où le cercle PiP dégénéré en preview alors que l'export était
    /// juste, et l'ombre proportionnellement plus faible en 4K qu'en 1080p. Une fraction n'a
    /// pas d'unité à confondre : le natif multiplie par ce que sa référence mesure ici et
    /// maintenant.
    pub roundness_frac: f32,
    /// 0..1 flou de mouvement.
    pub motion_blur: f32,
    /// Cadre dessiné autour de l'enregistrement. `#[serde(default)]` : l'app omet la clé quand
    /// il n'y en a pas, et tout payload d'avant le cadre se lit « sans cadre ».
    #[serde(default)]
    pub frame: SceneFrame,
    /// Thème du cadre, clair ou sombre, pour TOUS les cadres — chrome de fenêtre comme appareils
    /// modelés. `#[serde(default)]` = clair. Les anciennes valeurs `window-light` /
    /// `window-dark` portaient le thème dans le cadre lui-même et continuent de le faire :
    /// `SceneFrame::theme_override` les résout, ce champ est ignoré pour elles.
    #[serde(default)]
    pub frame_theme: SceneFrameTheme,
    /// Réglage « Depth of field » : défocalise l'écran incliné selon sa profondeur (mode 8),
    /// net au focus du zoom. Sans effet hors tilt. Allumé par défaut, clé absente comprise : il
    /// ne s'applique qu'aux zooms inclinés, où il suit l'angle réel.
    #[serde(default = "default_true")]
    pub depth_of_field: bool,
}

fn default_true() -> bool {
    true
}

/// Le cadre autour de l'écran (`effects.frame` côté TS). Une valeur inconnue — un cadre ajouté
/// par une version plus récente de l'app — retombe sur `None` au lieu de faire échouer toute la
/// scène : l'enregistrement reste rendu, sans cadre.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SceneFrame {
    /// Chrome de fenêtre : barre de titre, trois pastilles, filet. Dessiné à plat dans le plan de
    /// l'écran (mode 14). Son thème vient de `SceneEffects::frame_theme`, comme celui des
    /// appareils.
    Window,
    /// Les trois appareils, modelés en vraie 3D (mode 17) : un corps avec épaisseur, un
    /// micro-chanfrein et une lunette, la face écran exactement sur le plan du métrage.
    Laptop,
    Phone,
    /// Le moniteur de bureau (« Screen » dans le panneau).
    Monitor,
    /// Anciennes valeurs : le thème était dans le cadre. Un projet qui les porte encore doit
    /// rendre exactement ce qu'il rendait, sans migration côté document — `theme_override` les
    /// ramène au chrome de fenêtre plus le thème qu'elles nomment.
    WindowLight,
    WindowDark,
    /// Dernier : serde n'accepte `other` que sur la dernière variante.
    #[default]
    #[serde(other)]
    None,
}

/// Thème d'un cadre : la matière de la coque et du chrome. S'applique à TOUS les cadres.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SceneFrameTheme {
    /// Argent / blanc, chrome clair.
    #[default]
    Light,
    /// Graphite, chrome sombre. Dernier : `other` n'est accepté que sur la dernière variante.
    #[serde(other)]
    Dark,
}

impl SceneFrame {
    /// Le cadre est-il un appareil modelé (mode 17) plutôt que le chrome plat (mode 14) ?
    pub fn is_device(self) -> bool {
        matches!(self, Self::Laptop | Self::Phone | Self::Monitor)
    }

    /// Le cadre effectivement dessiné : les anciennes valeurs se ramènent au chrome de fenêtre.
    pub fn resolved(self) -> SceneFrame {
        match self {
            Self::WindowLight | Self::WindowDark => Self::Window,
            other => other,
        }
    }

    /// Le thème que le cadre impose de lui-même, `None` s'il suit `SceneEffects::frame_theme`.
    pub fn theme_override(self) -> Option<SceneFrameTheme> {
        match self {
            Self::WindowLight => Some(SceneFrameTheme::Light),
            Self::WindowDark => Some(SceneFrameTheme::Dark),
            _ => None,
        }
    }
}

/// Fond derrière l'écran (parsé depuis `settings.wallpaper`).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SceneBackground {
    Color { color: String },
    Gradient {
        #[serde(rename = "angleDeg")]
        angle_deg: f32,
        stops: Vec<String>,
        /// Position 0..1 de chaque stop le long du dégradé, telle que CSS la résout. Absente d'une
        /// scène plus ancienne : les stops se répartissent alors à égale distance, comme en CSS.
        #[serde(default)]
        offsets: Vec<f32>,
        /// Absent pour un fond immobile : l'app n'émet la clé que si un mouvement est choisi,
        /// donc la scène d'un projet sans animation ne bouge pas d'un octet.
        #[serde(default)]
        motion: WallpaperMotion,
    },
    Image {
        path: String,
        /// Comme pour le dégradé : absent pour un fond immobile.
        #[serde(default)]
        motion: WallpaperMotion,
    },
}

/// Mouvement du fond d'écran (`settings.wallpaperMotion`), lu dans `fx.w` par le mode 5 (dégradé)
/// et le mode 6 (image). Une couleur unie n'en porte pas : rien n'y bougerait.
///
/// Une valeur inconnue (projet ouvert par une version plus ancienne que celle qui l'a écrit)
/// retombe sur `None` au lieu de faire échouer le parse de toute la scène.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WallpaperMotion {
    Drift,
    Aurora,
    Waves,
    // Dernier : serde n'accepte `other` que sur la dernière variante.
    #[default]
    #[serde(other)]
    None,
}

/// Une annotation de la timeline (temps en secondes, source du clip).
///
/// Espace de coordonnées — à respecter au rendu : `x`/`y`/`w`/`h` sont des fractions du **rect
/// écran**, pas du cadre de sortie (le calque web reçoit `layout.screenRect` comme conteneur), et
/// elles ne subissent **pas** le crop de zoom : l'overlay est frère de l'élément qui porte la
/// transform, donc les annotations restent en place pendant que le contenu zoome dessous.
///
/// Exception : `kind: "blur"`. Un masque de confidentialité qui resterait en place laisserait
/// sortir de dessous ce qu'il cache ; il suit donc le contenu sous le zoom et l'inclinaison 3D
/// (`FrameGeometry::privacy_mask`). Les mêmes `x`/`y`/`w`/`h` désignent alors le contenu couvert
/// au repos.
///
/// `space: "frame"` change cette boîte de référence pour le **cadre de sortie**. Seuls les
/// sous-titres l'envoient : une annotation est posée sur la vidéo visible et doit donc suivre le
/// rect écran, alors qu'un sous-titre appartient au cadre que le spectateur voit et doit rester
/// immobile quand le padding rétrécit l'image dessous (issue #396). La clé est absente pour les
/// annotations, dont la charge utile ne bouge pas d'un octet.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneAnnotation {
    #[serde(default)]
    pub id: String,
    /// Voir `SceneZoomRegion::clip_index`.
    #[serde(default)]
    pub clip_index: Option<usize>,
    pub start_sec: f64,
    pub end_sec: f64,
    /// "text" | "image" | "figure" | "blur".
    pub kind: String,
    /// `Some("frame")` = coordonnées rapportées au cadre de sortie ; absent ou toute autre
    /// valeur = rect écran, le comportement historique.
    ///
    /// Volontairement `Option<String>` et non une enum : serde refuse une variante inconnue
    /// d'une enum unitaire sans `#[serde(other)]`, donc un futur `"space":"safe-area"` ferait
    /// échouer `Scene::from_json` **en entier** sur un binaire plus ancien. En chaîne, l'inconnu
    /// retombe simplement sur le rect écran.
    #[serde(default)]
    pub space: Option<String>,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    /// Ordre de peinture ; l'app envoie déjà la liste triée croissante.
    #[serde(default)]
    pub z_index: i32,
    #[serde(default)]
    pub text: Option<SceneAnnotationText>,
    #[serde(default)]
    pub image_path: Option<String>,
    #[serde(default)]
    pub figure: Option<SceneAnnotationFigure>,
    #[serde(default)]
    pub blur: Option<SceneAnnotationBlur>,
    /// Present for `kind: "pip"`.
    #[serde(default)]
    pub pip: Option<SceneAnnotationPip>,
    /// How an image comes in and goes out (`pip_animation` kinds, plus "press"). Absent: it simply
    /// appears and disappears, as images always did.
    #[serde(default)]
    pub image_animation: Option<String>,
    /// The length of that way in and out, in milliseconds.
    #[serde(default)]
    pub image_animation_ms: Option<f32>,
    /// Drawn behind the speaker: after the camera, then the person is drawn again over it through
    /// the segmentation mask. Without a mask (no camera, or a backend that has no such pass) it is
    /// drawn on top like any other annotation.
    #[serde(default)]
    pub behind: bool,
}

impl SceneAnnotation {
    /// La boîte que `x`/`y`/`w`/`h` — **et** `text.font_size_rel` — mesurent, en fractions de
    /// sortie. Le cadre de sortie est la cible de rendu, donc `[0, 0, 1, 1]` par construction.
    ///
    /// Un seul point de décision, partagé par les trois backends : le rect ET le dénominateur de
    /// la police doivent basculer ensemble. Mesurer le rect sur le cadre en dimensionnant le texte
    /// sur le rect écran immobiliserait le sous-titre tout en continuant de rétrécir ses lettres
    /// avec le curseur de padding.
    pub fn anchor_rect(&self, screen_dst: [f32; 4]) -> [f32; 4] {
        if self.in_frame_space() { [0.0, 0.0, 1.0, 1.0] } else { screen_dst }
    }

    /// `true` pour une entrée mesurée sur le cadre de sortie (`space: "frame"`, les sous-titres).
    pub fn in_frame_space(&self) -> bool {
        self.space.as_deref() == Some("frame")
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneAnnotationText {
    pub content: String,
    /// Chaînes CSS, parsées ici comme la couleur de fond (`parse_hex`) ; "transparent" = pas de
    /// remplissage.
    pub color: String,
    pub background_color: String,
    /// Taille de police en **fraction de la hauteur du rect écran**, comme tout le reste de ce
    /// contrat : à multiplier par la hauteur du rect en pixels de sortie. La preview applique le
    /// même produit contre sa propre boîte (`annotationScale.ts`), donc preview et rendu
    /// s'accordent à n'importe quelle résolution.
    pub font_size_rel: f32,
    pub font_family: String,
    /// A family that ships with the app, drawn instead of `font_family` when that font is not on
    /// the machine (an own look naming a Mac font). Absent: the text draws as it always did,
    /// whatever the family. Only text that asks for it falls back.
    #[serde(default)]
    pub font_fallback: Option<String>,
    pub font_weight: String,
    pub font_style: String,
    pub text_decoration: String,
    pub text_align: String,
    /// Quelle arête du bloc de texte est épinglée à sa boîte : `"top"` / `"center"`
    /// / `"bottom"`. Absent = `"center"`, le comportement historique — les
    /// annotations n'émettent jamais la clé et ne bougent donc pas d'un pixel.
    /// Les sous-titres l'émettent pour que l'arête ancrée tienne quand le texte
    /// gagne une ligne (un bloc centré voit ses deux arêtes se déplacer).
    ///
    /// `Option<String>` et pas une enum, pour la même raison que `space` : serde
    /// rejette une variante d'unité inconnue, donc une valeur future ferait
    /// échouer `Scene::from_json` *en entier* sur un binaire plus ancien, au lieu
    /// de coûter un seul sous-titre mal placé.
    #[serde(default)]
    pub vertical_align: Option<String>,
    #[serde(default)]
    pub animation: Option<String>,
    /// How long that animation takes to come in, in milliseconds. Absent: today's constant
    /// (`TEXT_ANIMATION_DURATION_MS`); `0` is no motion at that end. Only a caption of a look
    /// sends it (its subtitle comes in over 8 frames, not 700 ms); an annotation never does.
    #[serde(default)]
    pub animation_ms: Option<f32>,
    /// The same for the way out (`TEXT_EXIT_DURATION_MS` when absent).
    #[serde(default)]
    pub animation_out_ms: Option<f32>,
    /// Ce qu'une partie du texte fait autrement : le mot qui s'allume, le mot d'accent. Absent :
    /// le texte uni de toujours.
    #[serde(default)]
    pub runs: Vec<SceneTextRun>,
    #[serde(default)]
    pub stroke: Option<SceneTextStroke>,
    #[serde(default)]
    pub shadow: Option<SceneTextShadow>,
    /// Lumière, dégradés, plasma, reflet : cf. `text_fx`. Absent : le texte de toujours.
    /// Illisible : pareil, un projet édité à la main ne perd pas toute sa scène pour un effet.
    #[serde(default, deserialize_with = "lenient_fx")]
    pub fx: Option<SceneTextFx>,
    /// `"difference"`: the word inverts what is behind it (white text only; macOS draws it, the
    /// other backends ignore the key and draw a plain white word). Any other value means nothing.
    #[serde(default)]
    pub blend: Option<String>,
}

fn lenient_fx<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<SceneTextFx>, D::Error> {
    let value = serde_json::Value::deserialize(de)?;
    Ok(serde_json::from_value(value).ok())
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneTextFill {
    #[serde(default)]
    pub kind: String,
    /// Une rampe par ligne, en boucle.
    #[serde(default)]
    pub palettes: Vec<Vec<String>>,
    #[serde(default)]
    pub angle: f32,
    #[serde(default)]
    pub flow: f32,
    #[serde(default)]
    pub scale: f32,
    #[serde(default)]
    pub core: f32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneTextGlow {
    pub colors: Vec<String>,
    pub em: f32,
    pub strength: f32,
    #[serde(default)]
    pub night: Option<f32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneTextShine {
    pub color: String,
    pub period_ms: f32,
    pub sweep_ms: f32,
    pub em: f32,
    pub angle: f32,
    pub strength: f32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneTextHardShadow {
    pub color: String,
    pub x_em: f32,
    pub y_em: f32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneLinePlate {
    pub color: String,
    pub radius_em: f32,
    pub pad_x_em: f32,
    pub pad_y_em: f32,
    #[serde(default)]
    pub block: bool,
    /// An outline along the plate's own edge. Absent: no outline. The other backends ignore it.
    #[serde(default)]
    pub stroke: Option<SceneLinePlateStroke>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneLinePlateStroke {
    pub color: String,
    /// Stroke width, in font sizes.
    pub em: f32,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneTextFx {
    #[serde(default)]
    pub fill: Option<SceneTextFill>,
    #[serde(default)]
    pub glow: Option<SceneTextGlow>,
    #[serde(default)]
    pub shine: Option<SceneTextShine>,
    #[serde(default)]
    pub hard_shadow: Option<SceneTextHardShadow>,
    #[serde(default)]
    pub bevel: f32,
    #[serde(default)]
    pub tracking_em: f32,
    #[serde(default)]
    pub line_plate: Option<SceneLinePlate>,
    #[serde(default)]
    pub leading: f32,
    #[serde(default)]
    pub enter: Option<String>,
}

/// Une partie du texte, en unités UTF-16 comme le compte la chaîne JS qui l'a écrite.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneTextRun {
    pub start: usize,
    pub len: usize,
    #[serde(default)]
    pub color: Option<String>,
    /// Une pastille arrondie sous ce mot.
    #[serde(default)]
    pub pill: Option<String>,
    #[serde(default)]
    pub font_family: Option<String>,
    /// A shipped family drawn when `font_family` is not installed (macOS only; the other backends
    /// ignore it).
    #[serde(default)]
    pub font_fallback: Option<String>,
    #[serde(default)]
    pub size_mul: Option<f32>,
    #[serde(default)]
    pub italic: bool,
    /// Un halo de cette couleur autour de ce mot seul.
    #[serde(default)]
    pub glow: Option<String>,
    /// Ce mot avec son propre remplissage.
    #[serde(default)]
    pub fill: Option<SceneTextFill>,
    /// Le mot grandit jusqu'à `pop_peak`, puis reste à `pop_hold`.
    #[serde(default)]
    pub pop_peak: Option<f32>,
    #[serde(default)]
    pub pop_hold: Option<f32>,
    /// Pas encore dit : il garde sa place et ne se voit pas.
    #[serde(default)]
    pub hide: bool,
    /// La pastille arrive d'ici : `[start, len]` du mot précédent.
    #[serde(default)]
    pub pill_from: Option<(usize, usize)>,
}

/// Le contour des lettres. `em` : en fraction de la taille de police.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneTextStroke {
    pub color: String,
    pub em: f32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneTextShadow {
    pub color: String,
    pub blur_em: f32,
    pub y_em: f32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneAnnotationFigure {
    /// "up" | "down" | "left" | "right" | "up-right" | "up-left" | "down-right" | "down-left".
    pub direction: String,
    pub color: String,
    pub stroke_width: f32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneAnnotationBlur {
    /// "blur" | "mosaic".
    pub style: String,
    /// "rectangle" | "oval" | "freehand".
    pub shape: String,
    /// "white" | "black".
    pub color: String,
    pub intensity: f32,
    pub block_size: f32,
    /// Fractions du rect écran, même espace que le rect.
    #[serde(default)]
    pub freehand_points: Option<Vec<SceneAnnotationPoint>>,
}

/// A picture-in-picture of the footage itself: a rect of the decoded source frame (say the
/// Program window of an NLE) replayed inside the annotation's own `x`/`y`/`w`/`h` box, with
/// rounded corners, a border and a drop shadow.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneAnnotationPip {
    /// u0, v0, u1, v1 in the decoded source frame, 0..1, before any zoom crop.
    pub src: [f32; 4],
    /// Corner radius as a fraction of the destination box's shorter side.
    #[serde(default)]
    pub radius_frac: f32,
    /// Border thickness as a fraction of the output frame's shorter side. 0 = none.
    #[serde(default)]
    pub border_frac: f32,
    /// `#rrggbb`.
    #[serde(default)]
    pub border_color: String,
    /// Drop-shadow strength, 0..1. 0 = none.
    #[serde(default)]
    pub shadow: f32,
    /// How the PiP comes in and goes out: "none" | "fade" | "pop" | "slide-up" | "slide-left" |
    /// "slide-right". Anything else is read as "none".
    #[serde(default)]
    pub animation: String,
    /// Length of the way in and of the way out, in milliseconds.
    #[serde(default = "default_pip_animation_ms")]
    pub animation_ms: f32,
}

fn default_pip_animation_ms() -> f32 {
    350.0
}

/// A PiP's look `t` seconds into the take: `(alpha, scale, dx, dy)`, with `dx`/`dy` in fractions of
/// the output frame. The way in runs over the first `animation_ms` after `start`, the way out
/// mirrors it over the last `animation_ms` before `end`; a PiP shorter than both is only ever
/// partly in. Everything eases out.
pub fn pip_animation(kind: &str, t: f32, start: f32, end: f32, duration_ms: f32) -> (f32, f32, f32, f32) {
    let dur = duration_ms / 1000.0;
    if dur <= 0.0
        || !matches!(kind, "fade" | "pop" | "press" | "slide-up" | "slide-left" | "slide-right")
    {
        return (1.0, 1.0, 0.0, 0.0);
    }
    let ease = |x: f32| 1.0 - (1.0 - x.clamp(0.0, 1.0)).powi(3);
    let presence = ease((t - start) / dur).min(ease((end - t) / dur));
    let away = 1.0 - presence;
    match kind {
        "pop" => (presence, 0.8 + 0.2 * presence, 0.0, 0.0),
        // A key going down: it lands a little big, settles with a small overshoot, and leaves by
        // fading. The alpha is quick so the key is there the moment it is pressed.
        "press" => {
            let p = ((t - start) / dur).clamp(0.0, 1.0);
            let back = 1.0 + 2.70158 * (p - 1.0).powi(3) + 1.70158 * (p - 1.0).powi(2);
            let leave = ease((end - t) / dur);
            (ease(p * 2.0).min(leave), 0.82 + 0.18 * back, 0.0, 0.0)
        }
        "slide-up" => (presence, 1.0, 0.0, away * 0.08),
        "slide-left" => (presence, 1.0, -away * 0.12, 0.0),
        "slide-right" => (presence, 1.0, away * 0.12, 0.0),
        _ => (presence, 1.0, 0.0, 0.0),
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct SceneAnnotationPoint {
    pub x: f32,
    pub y: f32,
}

/// Une zone de zoom de la timeline (temps en secondes).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneZoomRegion {
    /// Identifiant stable — nécessaire pour apparier les régions adjacentes (connected pan).
    /// `#[serde(default)]` : champ ajouté après coup.
    #[serde(default)]
    pub id: String,
    /// Index du clip dont les temps source portent cette région. `None` garde la compatibilité
    /// avec les payloads antérieurs et déclenche le repli par chevauchement de fenêtre source.
    #[serde(default)]
    pub clip_index: Option<usize>,
    pub start_sec: f64,
    pub end_sec: f64,
    /// échelle cible (>1 = zoom avant).
    pub scale: f32,
    /// Le point de focus, 0..1 : du recadrage de l'écran pour un zoom écran ; de l'image ENTIÈRE de
    /// la caméra (avant tout recadrage) pour un zoom caméra (`Scene::camera_zoom_regions`).
    pub focus_x: f32,
    pub focus_y: f32,
    /// "manual" | "auto" (suit la télémétrie curseur) | "face" (suit la piste du visage du clip
    /// actif, `SceneClip::face_track`) | null (= manual). Sur la caméra (`Scene::camera_zoom_regions`),
    /// "auto" se lit comme "face" : le pointeur est un point de l'écran.
    #[serde(default)]
    pub focus_mode: Option<String>,
    /// La caméra 3D du zoom : un angle fixe ("iso" | "left" | "right"), la caméra réelle qui
    /// tourne autour de l'écran ("orbit", cf. `camera.rs` : avec le pointeur en focus auto,
    /// posée par le point de focus en manuel), ou null (écran droit). Une valeur inconnue rend
    /// l'écran droit.
    pub rotation: Option<String>,
    /// La région entière tombe sur une portion qu'un trim retire. Ses temps sont donc HORS de
    /// la fenêtre source de `clip_index`, qui n'est là que pour l'adresser (le segment que la
    /// coupe interrompt, cf. `cutAddressingSegmentIndex` côté TS).
    ///
    /// Conséquence de rendu : la région est jouée SÈCHE, pleine force sur `[start_sec, end_sec)`
    /// et rien en dehors — ni fenêtre d'ease-in/ease-out, ni chaînage avec une région voisine.
    /// C'est ce qui garde la coupe : un export ne compose jamais de frame à ces temps source,
    /// alors qu'une enveloppe de transition, elle, déborderait sur les frames gardées d'à côté.
    /// L'utilisateur qui pose la tête de lecture sur le trim voit l'effet ; le rendu, non.
    /// `#[serde(default)]` : absent de tout payload sans trim sous un modificateur (issue #216).
    #[serde(default)]
    pub under_trim: bool,
    /// Masque le curseur pendant cette région de zoom.
    #[serde(default)]
    pub hide_cursor: bool,
    /// A zoom that plays dry on its span, with no ease reaching outside: "hold" stays at `scale`, "in"
    /// and "out" drift between 1× and `scale`, "emphasis" goes up at the middle and back. Null: the
    /// usual zoom, easing in before its span and out after it.
    #[serde(default)]
    pub motion: Option<String>,
}

/// Une zone de vitesse portée par le temps source d'un clip.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneSpeedRegion {
    /// Index du clip dont les temps source portent cette région (voir `SceneZoomRegion`).
    #[serde(default)]
    pub clip_index: Option<usize>,
    pub start_sec: f64,
    pub end_sec: f64,
    pub speed: f64,
}

/// Une zone "Full Camera" de la timeline (temps en secondes) : la caméra PREND tout le cadre
/// pendant cette fenêtre (plein écran net — ni marge, ni arrondi, ni masque, ni fond derrière).
/// Pas de champs au-delà des bornes temporelles (miroir de `CameraFullscreenRegion`, TS).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneCameraFullscreenRegion {
    /// Index du clip dont les temps source portent cette région (voir `SceneZoomRegion`).
    #[serde(default)]
    pub clip_index: Option<usize>,
    pub start_sec: f64,
    pub end_sec: f64,
    /// La région commence avant ce morceau : un trim ou une frontière de clip l'a coupée, et
    /// `start_sec` est un bord de coupe, pas son vrai début. Pas de montée ici, plein cadre dès
    /// la première frame, comme un zoom dont l'ease-in tombe hors du clip.
    #[serde(default)]
    pub continues_before: bool,
    /// Pendant de `continues_before` à la fin : pas de descente au bord de la coupe.
    #[serde(default)]
    pub continues_after: bool,
    /// A scene change: this span takes this layout instead of the clip's own, easing in and out.
    /// Absent: the plain Full Camera above, in payloads from before scenes existed.
    #[serde(default)]
    pub layout: Option<ResolvedClipLayout>,
    /// The camera fills the frame during this scene.
    #[serde(default)]
    pub full_camera: bool,
    /// The scene just before touches this one, so this one eases from that scene's layout rather
    /// than dipping through the clip's own in between.
    #[serde(default)]
    pub from_layout: Option<ResolvedClipLayout>,
    #[serde(default)]
    pub from_full_camera: bool,
}

/// Un fragment de région d'effet shader (`docs/shader-effects.md`, B.5). Temps source du clip,
/// comme les autres régions ; la définition (code, paramètres) voyage avec chaque fragment.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneShaderEffect {
    #[serde(default)]
    pub clip_index: Option<usize>,
    pub start_sec: f64,
    pub end_sec: f64,
    /// L'étendue de la pilule ENTIÈRE en temps programme, d'où `ctx.region`. Absente : la
    /// progression court sur le fragment, en temps source.
    #[serde(default)]
    pub programme_start_sec: Option<f64>,
    #[serde(default)]
    pub programme_end_sec: Option<f64>,
    #[serde(default)]
    pub target: ShaderEffectTarget,
    /// Version du contrat. Une version que ce compositeur ne connaît pas ne se dessine pas.
    #[serde(default = "default_contract")]
    pub contract: u32,
    /// Le WGSL de l'agent : une `fn effect(uv: vec2<f32>) -> vec4<f32>`.
    pub code: String,
    /// Les paramètres déclarés, dans l'ordre de la struct `FxParams` générée.
    #[serde(default)]
    pub params: Vec<ShaderParamDecl>,
    /// Les valeurs, déjà normalisées par l'app : un nombre, ou 2 ou 4 floats.
    #[serde(default)]
    pub values: std::collections::HashMap<String, ShaderParamValue>,
}

fn default_contract() -> u32 {
    crate::shader_fx::CONTRACT
}

/// Ce qu'un effet transforme : l'image sans les textes, les textes seuls, ou les deux.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShaderEffectTarget {
    #[default]
    Image,
    Text,
    Both,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ShaderParamDecl {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: ShaderParamType,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ShaderParamType {
    Number,
    Toggle,
    Color,
    Point,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(untagged)]
pub enum ShaderParamValue {
    Scalar(f32),
    Vector(Vec<f32>),
}

/// Rendu du curseur.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneCursor {
    pub show: bool,
    /// Masque automatiquement le curseur après une période d'inactivité.
    #[serde(default)]
    pub auto_hide: bool,
    /// échelle directe (1 = défaut).
    pub size: f32,
    pub smoothing: f32,
    pub motion_blur: f32,
    pub click_bounce: f32,
    /// Curseur MODÉLISÉ en 3D (mode 15) : le curseur sculpté d'un état qui en a un
    /// (`SceneCursorSprite::sculpt`), sinon son sprite extrudé. `#[serde(default)]` : absent des
    /// projets et des JSON écrits avant le réglage, qui gardent donc le curseur plat.
    #[serde(default)]
    pub model3d: bool,
    /// Chaque clic donne un impact à l'écran, quelle que soit la caméra : sous un angle fixe le
    /// plan bascule du côté cliqué (`regions::click_impact`), sous la caméra réelle l'œil recule,
    /// sur un écran droit l'écran recule (`frame_geometry::plan_frame`).
    /// `#[serde(default)]` : l'app omet la clé quand elle est fausse.
    #[serde(default)]
    pub click_impact: bool,
    pub clip_to_bounds: bool,
    /// id du thème (jeu de sprites) — informatif ici : le natif consomme `cursor_sprites`.
    pub theme: String,
    /// Sprites par état de curseur (`"arrow"`, `"text"`, `"pointer"`, `"resize-ew"`, …), chemins
    /// absolus résolus côté app (compositorViewService, même mécanisme que le wallpaper image).
    /// Le thème choisi n'y fournit que les états qu'il possède ; l'app complète le reste avec
    /// l'art intégrée, si bien qu'ici la table est TOUJOURS complète ou vide.
    ///
    /// Vide → curseur math dot+ring, qui n'est qu'un filet de sécurité : ce n'est PAS à quoi
    /// ressemble un pointeur système, et l'afficher en temps normal était le bug « le curseur
    /// par défaut est un point dans un cercle ».
    /// `#[serde(default)]` : champ ajouté après coup, absent des JSON de test existants.
    #[serde(default)]
    pub cursor_sprites: std::collections::HashMap<String, SceneCursorSprite>,
}

/// Un sprite de curseur : image + point de pivot.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneCursorSprite {
    /// Chemin absolu d'un PNG/JPEG déchiffrable par le crate `image`.
    pub path: String,
    /// Pivot en FRACTION de l'image (0..1), pas en pixels : le sprite est redimensionné au
    /// réglage « taille du curseur », et seule une fraction survit à cette mise à l'échelle.
    /// Un pivot centré (0.5, 0.5) imposé à tous les sprites décalait la pointe d'autant plus
    /// que le curseur était agrandi — le bug que ce champ corrige.
    pub hotspot_x: f32,
    pub hotspot_y: f32,
    /// Le curseur sculpté de cet état en 3D, `"<thème>/<état>"` (`sculpt::sculpted_shape`) : les
    /// shaders le modèlent au lieu d'extruder le sprite, qui reste l'art en 2D.
    #[serde(default)]
    pub sculpt: Option<String>,
    /// Le verre de cet état à plat, `"<thème>/<état>"` comme `sculpt` mais 3D éteinte comprise :
    /// le shader dessine ce modèle en lentille de verre posée sur l'image (mode 19,
    /// `frame_geometry::cursor_glass_cb`) au lieu du sprite, qui ne sert plus qu'au sélecteur.
    #[serde(default)]
    pub glass: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneCrop {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    /// The camera's crop position (0..1 per axis, 0.5 centred): where the cover window sits when
    /// the crop is the whole frame and so has no room of its own to pan in. Camera only; absent
    /// (and for the screen's crop): centred, as before.
    #[serde(default)]
    pub pan: Option<[f32; 2]>,
}

/// Audio finishing. Deliberately limited to a linear gain — the one operation the editor
/// preview can apply identically to the source file it plays. See `audio::finish_audio`
/// before adding a field here; a sync offset was tried and removed.
///
/// The field carries `#[serde(default)]`: a payload from a build that predates it must
/// degrade to "that stage is neutral", not fail the whole scene.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneAudio {
    #[serde(default)]
    pub gain_db: f32,
    /// Levels of the recording's two sources, for a take that carries them on separate tracks
    /// (macOS, microphone and system audio together). Ignored for a take with one audio track.
    #[serde(default)]
    pub system_gain_db: f32,
    #[serde(default)]
    pub voice_gain_db: f32,
}

/// Where a take's system audio dips under its voice, written once when the take was analysed.
/// `regions` are the stretches the voice speaks, in source seconds of the recording; the dip is
/// `depth_db` deep. A separate `Scene` field, not part of `SceneAudio`, which stays `Copy`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneStemDuck {
    #[serde(default)]
    pub depth_db: f32,
    #[serde(default)]
    pub regions: Vec<[f64; 2]>,
}

/// One imported audio track (issue #350) mixed over the assembled programme —
/// voiceover / BGM / SFX. Deliberately a SEPARATE `Scene` field rather than a
/// member of `SceneAudio`, so `SceneAudio` stays `Copy` and the pipelines keep
/// copying it out of a borrow unchanged.
///
/// `start_sec` is the track's head on the OUTPUT programme; `trim_start_sec` /
/// `trim_end_sec` window the source file (both source seconds). The renderer
/// resolves `start_sec` from the track's raw timeline position — equal to it when
/// the project has no trims/speed, which is the case this first cut mixes exactly.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneAudioTrack {
    pub path: String,
    #[serde(default)]
    pub start_sec: f64,
    #[serde(default)]
    pub gain_db: f32,
    #[serde(default)]
    pub trim_start_sec: f64,
    #[serde(default)]
    pub trim_end_sec: Option<f64>,
    /// Ramp lengths at this entry's own edges, in seconds. The app puts them only
    /// on the pieces that touch the track's real start and end, so a split or
    /// looping track fades once instead of at every cut or repeat.
    ///
    /// `#[serde(default)]` for the usual reason: a payload from a build that
    /// predates the field must degrade to "no fade", not fail the whole scene.
    #[serde(default)]
    pub fade_in_sec: f64,
    #[serde(default)]
    pub fade_out_sec: f64,
    /// A voiceover is voice: it is loudness-normalised like the recording's own audio.
    /// A music bed is not. `#[serde(default)]` reads an older payload as music, which is
    /// what every imported file was before voiceovers were recorded in the app.
    #[serde(default)]
    pub kind: SceneAudioTrackKind,
}

/// `AxcutAudioTrack["kind"]` on the app side.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SceneAudioTrackKind {
    #[default]
    Music,
    Voiceover,
}

/// One click to be heard: `time_sec` is its place on the OUTPUT programme, `gain` the linear
/// level of the hit (side clicks a little quieter than the left), `release` which of the two
/// samples to play.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneClickHit {
    pub time_sec: f64,
    #[serde(default = "default_one")]
    pub gain: f32,
    #[serde(default)]
    pub release: bool,
}

/// The "mouse clicks" toggle: the recorded click times, already projected onto the programme,
/// plus the two hit samples to play them with.
///
/// Deliberately not an imported audio track. A bed baked into one file cannot follow an edit —
/// `SceneAudioTrack`'s content is placed, never stretched, so every hit after a speed region
/// drifts — while hits laid out here are positioned by the app's own projection, the same one
/// imported audio tracks are placed with, so they cannot disagree with the picture.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneClickSound {
    /// Absolute paths to the press and release samples, 48 kHz-friendly WAV files. `default` for
    /// the usual reason: a half-written block must cost the sound, never the whole scene parse.
    #[serde(default)]
    pub down_path: String,
    #[serde(default)]
    pub up_path: String,
    #[serde(default)]
    pub hits: Vec<SceneClickHit>,
}

fn default_one() -> f32 {
    1.0
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneOutput {
    pub width: u32,
    pub height: u32,
    /// null = fps du 1er clip.
    pub fps: Option<f64>,
}

/// Effet d'arrière-plan de la webcam.
///
/// Ne porte que le MODE et ses paramètres — jamais des pixels. Le masque par pixel vient de
/// la segmentation qui tourne dans ce processus (`segmentation.rs`) et arrive au shader comme
/// texture `t3`. Une version antérieure faisait cuire le composite côté app et l'envoyait
/// comme piste vidéo : le codec ne sait pas porter l'alpha, et preview et export divergeaient.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneWebcamEffect {
    /// "none" | "transparent" | "blur" | "custom"
    pub mode: String,
    /// 0..1, seulement pour `blur`.
    #[serde(default)]
    pub blur_intensity: f32,
    /// Fond derrière le sujet pour `custom`, parsé comme `settings.wallpaper`.
    #[serde(default)]
    pub background: Option<SceneBackground>,
    /// Chemin du modèle ONNX de segmentation. Même convention que `SceneCursorSprite::path`
    /// ou qu'un wallpaper image : c'est l'app qui sait où ses assets sont installés, le
    /// natif ne devine pas. Absent = pas de segmentation, l'effet reste éteint.
    #[serde(default)]
    pub model_path: Option<String>,
}

impl SceneWebcamEffect {
    /// Whether the scene needs the person mask: an effect that draws with it, or `"matte"`, which
    /// draws the camera as filmed and keeps the mask only for graphics behind the speaker.
    pub(crate) fn wants_mask(&self) -> bool {
        self.shader_code() > 0.0 || self.mode == "matte"
    }

    /// Code passé au shader dans `fx.z` : 0 = aucun (la webcam se dessine telle quelle),
    /// 1 = détourage, 2 = flou, 3 = fond personnalisé.
    pub(crate) fn shader_code(&self) -> f32 {
        Self::code_of(&self.mode)
    }

    pub(crate) fn code_of(mode: &str) -> f32 {
        match mode {
            "transparent" => 1.0,
            "blur" => 2.0,
            "custom" => 3.0,
            _ => 0.0,
        }
    }
}

/// Tout ce dont le natif a besoin pour composer la scène, sérialisé depuis un document.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    pub clips: Vec<SceneClip>,
    pub layout: SceneLayout,
    pub effects: SceneEffects,
    pub background: SceneBackground,
    pub zoom_regions: Vec<SceneZoomRegion>,
    /// The camera's own zooms, the same shape as `zoom_regions`: each pushes in on the camera's
    /// picture inside its box, wherever the camera is, and never moves the screen (as a screen zoom
    /// never zooms the camera). Their `focus_x/y` is 0..1 of the WHOLE camera picture (before any
    /// crop), like the face track; the compositor maps it into the camera's crop and cut. Absent: no
    /// camera zoom, as in every scene written before this.
    #[serde(default)]
    pub camera_zoom_regions: Vec<SceneZoomRegion>,
    /// `#[serde(default)]` : champ ajouté après coup, absent des JSON de test existants.
    #[serde(default)]
    pub annotations: Vec<SceneAnnotation>,
    /// `#[serde(default)]` : champ ajouté après coup, absent des JSON de test existants.
    #[serde(default)]
    pub speed_regions: Vec<SceneSpeedRegion>,
    /// `#[serde(default)]` : champ ajouté après coup, absent des JSON de test existants.
    #[serde(default)]
    pub camera_fullscreen_regions: Vec<SceneCameraFullscreenRegion>,
    pub cursor: SceneCursor,
    /// Global audio finishing. Default keeps old scene payloads bit-for-bit compatible.
    #[serde(default)]
    pub audio: SceneAudio,
    /// Imported audio tracks mixed over the programme (issue #350). `#[serde(default)]`:
    /// absent from every scene written before this, and from a project with none.
    #[serde(default)]
    pub audio_tracks: Vec<SceneAudioTrack>,
    /// The recording's system-audio dip under its voice. Absent: no ducking.
    #[serde(default)]
    pub stem_duck: Option<SceneStemDuck>,
    /// Click hits for the "mouse clicks" toggle. `#[serde(default)]`: an empty `hits` is the
    /// same as the field being absent, which is every scene written before this.
    #[serde(default)]
    pub click_sound: SceneClickSound,
    /// Crop écran par clip, dans le même ordre que `clips` (`cropByClip` côté TS).
    #[serde(default)]
    pub crop_by_clip: Vec<Option<SceneCrop>>,
    /// Effet d'arrière-plan de la webcam. Absent = aucun effet.
    #[serde(default)]
    pub webcam_effect: Option<SceneWebcamEffect>,
    /// Draw only the annotations, on a transparent frame: the overlay layer of an export for an
    /// editor (`alpha_export`). macOS compositor only. Absent: the whole picture.
    #[serde(default)]
    pub overlay_only: bool,
    /// Effets shader écrits par un agent (`shader_fx`). Absent = aucun.
    #[serde(default)]
    pub shader_effects: Vec<SceneShaderEffect>,
    /// État de rendu interne, positionné par `for_clip_window` (jamais envoyé par l'app).
    #[serde(skip)]
    pub(crate) active_clip_index: usize,
    pub output: SceneOutput,
}

impl Scene {
    /// Parse le JSON produit par `buildSceneDescription` (TS).
    pub fn from_json(json: &str) -> anyhow::Result<Scene> {
        Ok(serde_json::from_str(json)?)
    }

    /// Copie de scène limitée aux régions du clip actif. `clipIndex` est l'identité fiable
    /// lorsque plusieurs clips réutilisent les mêmes temps source ; son absence retombe sur le
    /// chevauchement avec la fenêtre source pour accepter les anciens payloads.
    ///
    /// Les deux tests étaient jusqu'ici cumulés, ce que la phrase ci-dessus ne dit pas : le
    /// chevauchement est le REPLI, pas une seconde condition. La différence n'apparaît que pour
    /// une région hors fenêtre, et une seule l'est — celle qui vit sous un trim (`under_trim`,
    /// cf. `SceneZoomRegion`). L'app en émet une par modificateur entièrement coupé, adressée au
    /// segment que la coupe interrompt, pour que la tête de lecture posée sur le trim montre ce
    /// qu'il y a dessous. Exiger le chevauchement l'aurait filtrée ici même.
    pub(crate) fn for_clip_window(
        &self,
        clip_index: usize,
        source_start_sec: f64,
        source_end_sec: f64,
    ) -> Scene {
        let belongs = |region_clip_index: Option<usize>, start_sec: f64, end_sec: f64| {
            let overlaps_window = end_sec > source_start_sec && start_sec < source_end_sec;
            region_clip_index
                .map(|i| i == clip_index)
                .unwrap_or(overlaps_window)
        };
        let mut scene = self.clone();
        scene.zoom_regions.retain(|region| {
            belongs(region.clip_index, region.start_sec, region.end_sec)
        });
        scene.camera_zoom_regions.retain(|region| {
            belongs(region.clip_index, region.start_sec, region.end_sec)
        });
        scene.speed_regions.retain(|region| {
            belongs(region.clip_index, region.start_sec, region.end_sec)
        });
        scene.camera_fullscreen_regions.retain(|region| {
            belongs(region.clip_index, region.start_sec, region.end_sec)
        });
        scene.annotations.retain(|annotation| {
            belongs(annotation.clip_index, annotation.start_sec, annotation.end_sec)
        });
        scene.shader_effects.retain(|effect| {
            belongs(effect.clip_index, effect.start_sec, effect.end_sec)
        });
        // Le layout dépend de la FORME de la source du clip (dimensions natives × crop), qui
        // varie d'un clip à l'autre. On installe donc celui du clip composé dans les champs
        // scalaires : `compose_frame` continue de lire un seul `layout`, sans jamais avoir à
        // savoir qu'il en existe un par clip. Absent (payload ancien) → on garde les scalaires.
        if let Some(Some(l)) = scene.layout.layout_by_clip.get(clip_index).cloned() {
            scene.layout.screen_rect = Some(l.screen_rect);
            scene.layout.webcam_rect = l.webcam_rect;
            scene.layout.webcam_dodge_rect = l.webcam_dodge_rect;
            scene.layout.webcam_cutout_line = l.webcam_cutout_line;
            scene.layout.screen_radius_frac = l.screen_radius_frac;
            scene.layout.webcam_radius_frac = l.webcam_radius_frac;
            scene.layout.screen_cover = l.screen_cover;
            scene.layout.screen_rest = l.screen_rest;
            scene.layout.screen_fixed = l.screen_fixed;
            if let Some(shape) = l.webcam_shape {
                scene.layout.webcam_shape = shape;
            }
        }
        scene.active_clip_index = clip_index;
        scene
    }

    /// Installs `resolved` in the scalar fields `compose_frame` reads, as `for_clip_window` does.
    fn install_layout(&mut self, resolved: ResolvedClipLayout) {
        self.layout.screen_rect = Some(resolved.screen_rect);
        self.layout.webcam_rect = resolved.webcam_rect;
        self.layout.webcam_dodge_rect = resolved.webcam_dodge_rect;
        self.layout.webcam_cutout_line = resolved.webcam_cutout_line;
        self.layout.screen_radius_frac = resolved.screen_radius_frac;
        self.layout.webcam_radius_frac = resolved.webcam_radius_frac;
        self.layout.screen_cover = resolved.screen_cover;
        self.layout.screen_rest = resolved.screen_rest;
        self.layout.screen_fixed = resolved.screen_fixed;
        if let Some(shape) = resolved.webcam_shape {
            self.layout.webcam_shape = shape;
        }
        if let Some(shadow) = resolved.screen_shadow {
            self.effects.shadow = shadow;
        }
        if let Some(roundness) = resolved.roundness_frac {
            self.effects.roundness_frac = roundness;
        }
        if let Some(frame) = resolved.frame {
            self.effects.frame = frame;
        }
        if let Some(theme) = resolved.frame_theme {
            self.effects.frame_theme = theme;
        }
        if resolved.webcam_shadow.is_some() {
            self.layout.webcam_shadow = resolved.webcam_shadow;
        }
        if let Some(mirror) = resolved.webcam_mirror {
            self.layout.webcam_mirror = mirror;
        }
        if let Some(reactive) = resolved.webcam_reactive_zoom {
            self.layout.webcam_reactive_zoom = reactive;
        }
        if resolved.webcam_crop.is_some() {
            self.layout.webcam_crop = resolved.webcam_crop;
        }
        if resolved.webcam_effect.is_some() {
            self.layout.webcam_effect_mode = resolved.webcam_effect;
        }
        if resolved.webcam_blur.is_some() {
            self.layout.webcam_blur = resolved.webcam_blur;
        }
        if let Some(over_screen) = resolved.webcam_cutout_over_screen {
            self.layout.webcam_cutout_over_screen = over_screen;
        }
    }

    /// This scene with the layout a scene region asks for at `t` (source seconds), or `None` when
    /// no scene region is active and the clip's own layout stands.
    pub(crate) fn with_scene_layout_at(&self, t: f32) -> Option<Scene> {
        let clock = crate::regions::ScreenClock::new(&self.speed_regions, self.active_clip_index);
        let active = crate::regions::scene_region_at(&self.camera_fullscreen_regions, t, &clock)?;
        let region = active.region;
        let to = region.layout.as_ref()?;
        let own = ResolvedClipLayout {
            screen_rect: self.layout.screen_rect?,
            webcam_rect: self.layout.webcam_rect,
            webcam_dodge_rect: self.layout.webcam_dodge_rect,
            webcam_cutout_line: self.layout.webcam_cutout_line,
            screen_radius_frac: self.layout.screen_radius_frac,
            webcam_radius_frac: self.layout.webcam_radius_frac,
            webcam_shape: Some(self.layout.webcam_shape.clone()),
            screen_cover: self.layout.screen_cover,
            screen_rest: self.layout.screen_rest,
            screen_fixed: self.layout.screen_fixed,
            webcam_crop: self.layout.webcam_crop,
            ..Default::default()
        };
        // On the way out a scene returns to the clip's layout; only the way in has a neighbour.
        let (from, from_full) = match (&region.from_layout, active.leaving) {
            (Some(previous), false) => (previous, region.from_full_camera),
            _ => (&own, false),
        };
        // A camera filling the frame hides its layout's camera rect: `plan_frame` moves the box
        // between that rect and the full frame by `scene_full_camera`. Easing the rect at the
        // same time, from or to the hidden one, multiplied the two moves and sent the camera on
        // a detour through its hidden corner. So the full-camera side takes the other side's
        // rect, and the box goes straight between the full frame and the visible rect.
        // The corner radius and the dodge rect go with it: `plan_frame` sizes the radius off the
        // nominal box and dodges from it, so the hidden side's values would grow the corners on a
        // near-full camera and pull the box towards the hidden layout's dodge rect.
        let (mut from, mut to) = (from.clone(), to.clone());
        let take_visible = |hidden: &mut ResolvedClipLayout, visible: &ResolvedClipLayout| {
            hidden.webcam_rect = visible.webcam_rect;
            hidden.webcam_radius_frac = visible.webcam_radius_frac;
            hidden.webcam_dodge_rect = visible.webcam_dodge_rect;
        };
        match (from_full, region.full_camera) {
            (true, false) => take_visible(&mut from, &to),
            (false, true) => take_visible(&mut to, &from),
            _ => {}
        }
        let resolved = lerp_clip_layout(&from, &to, active.eased);
        let full = |t: f32| lerp_f32(from_full as u8 as f32, region.full_camera as u8 as f32, t);
        let (scene_full_camera, scene_full_camera_phase) = (full(active.eased), full(active.phase));
        let mut scene = self.clone();
        scene.install_layout(resolved);
        scene.layout.scene_full_camera = scene_full_camera;
        scene.layout.scene_full_camera_phase = scene_full_camera_phase;
        Some(scene)
    }
}

#[cfg(test)]
mod tests {
    fn text_with_line_plate(stroke: &str) -> SceneAnnotationText {
        serde_json::from_str(&format!(
            r##"{{"content":"Hi","color":"#ffffff","backgroundColor":"transparent","fontSizeRel":0.05,"fontFamily":"Helvetica","fontWeight":"bold","fontStyle":"normal","textDecoration":"none","textAlign":"center","fx":{{"linePlate":{{"color":"#000000","radiusEm":0.3,"padXEm":0.5,"padYEm":0.2,"block":true{stroke}}}}}}}"##
        ))
        .expect("text annotation")
    }

    #[test]
    fn a_line_plate_can_carry_a_stroke() {
        let with = text_with_line_plate(r##","stroke":{"color":"#ffffff","em":0.08}"##);
        let plate = with.fx.unwrap().line_plate.unwrap();
        let stroke = plate.stroke.expect("stroke");
        assert_eq!(stroke.color, "#ffffff");
        assert!((stroke.em - 0.08).abs() < 1e-6);
        let without = text_with_line_plate("");
        assert!(without.fx.unwrap().line_plate.unwrap().stroke.is_none());
    }

    fn scene_with_regions(regions: Vec<SceneCameraFullscreenRegion>) -> Scene {
        let json = r##"{"clips":[],"layout":{"preset":"picture-in-picture","webcamSize":1,"webcamShape":"rectangle","webcamMirror":false,"webcamPosition":null,"webcamReactiveZoom":false},"effects":{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0},"background":{"kind":"color","color":"#000000"},"zoomRegions":[],"cursor":{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"},"cropByClip":[],"output":{"width":1920,"height":1080,"fps":null}}"##;
        let mut scene = Scene::from_json(json).expect("scene json");
        scene.layout.screen_rect = Some(SceneRect { x: 0.0, y: 0.0, width: 1.0, height: 1.0 });
        scene.layout.webcam_rect = Some(SceneRect { x: 0.8, y: 0.8, width: 0.1, height: 0.1 });
        scene.layout.webcam_radius_frac = Some(0.5);
        scene.camera_fullscreen_regions = regions;
        scene
    }

    fn stack() -> ResolvedClipLayout {
        ResolvedClipLayout {
            screen_rect: SceneRect { x: 0.0, y: 0.0, width: 1.0, height: 0.5 },
            webcam_rect: Some(SceneRect { x: 0.0, y: 0.5, width: 1.0, height: 0.5 }),
            webcam_radius_frac: Some(0.0),
            screen_cover: true,
            ..Default::default()
        }
    }

    fn scene_region(start: f64, end: f64) -> SceneCameraFullscreenRegion {
        SceneCameraFullscreenRegion {
            start_sec: start,
            end_sec: end,
            layout: Some(stack()),
            ..Default::default()
        }
    }

    #[test]
    fn a_scene_eases_from_the_clip_layout_to_its_own_and_back() {
        let scene = scene_with_regions(vec![scene_region(2.0, 10.0)]);
        assert!(scene.with_scene_layout_at(1.0).is_none(), "before it, the clip's layout stands");
        let rect = |t: f32| scene.with_scene_layout_at(t).unwrap().layout.screen_rect.unwrap();
        let settled = rect(6.0);
        assert_eq!((settled.height, settled.width), (0.5, 1.0));
        let moving = rect(2.1);
        assert!(moving.height > 0.5 && moving.height < 1.0, "part way in: {}", moving.height);
        let camera = scene.with_scene_layout_at(2.1).unwrap().layout.webcam_rect.unwrap();
        assert!(camera.width > 0.1 && camera.width < 1.0, "camera moves too: {}", camera.width);
        let leaving = rect(9.9);
        assert!(leaving.height > 0.5 && leaving.height < 1.0, "part way back: {}", leaving.height);
    }

    #[test]
    fn the_camera_crop_glides_between_two_scenes_instead_of_jumping() {
        let whole = SceneCrop { x: 0.0, y: 0.0, width: 1.0, height: 1.0, pan: None };
        let framed = SceneCrop { x: 0.2, y: 0.3, width: 0.6, height: 0.6, pan: Some([0.8, 1.0]) };
        // The clip is framed whole; the scene crops the camera in.
        let mut region = scene_region(2.0, 10.0);
        region.layout = Some(ResolvedClipLayout { webcam_crop: Some(framed), ..stack() });
        let mut scene = scene_with_regions(vec![region]);
        scene.layout.webcam_crop = Some(whole);
        let crop = |t: f32| {
            let at = scene.with_scene_layout_at(t).unwrap();
            at.layout.webcam_crop.expect("a crop while the scene is on")
        };
        let settled = crop(6.0);
        assert_eq!((settled.x, settled.y, settled.width, settled.height), (0.2, 0.3, 0.6, 0.6));
        // Going in and coming back, no two frames a hundredth of a second apart hold crops that
        // far from each other: the crop is on its way, not switching at the middle of the move.
        for (from, to) in [(2.02_f32, 3.5_f32), (8.5, 9.98)] {
            let mut previous = crop(from).width;
            let mut t = from + 0.01;
            while t <= to {
                let width = crop(t).width;
                assert!((width - previous).abs() < 0.1, "the crop jumped at {t}: {previous} to {width}");
                previous = width;
                t += 0.01;
            }
        }
        let part_way = crop(2.1);
        assert!(part_way.width < 1.0 && part_way.width > 0.6, "part way in: {}", part_way.width);
        assert!(part_way.x > 0.0 && part_way.x < 0.2, "x part way: {}", part_way.x);
        let back = crop(9.9);
        assert!(back.width < 1.0 && back.width > 0.6, "part way back: {}", back.width);
    }

    #[test]
    fn a_scene_touching_the_one_before_starts_from_that_layout() {
        let mut region = scene_region(5.0, 10.0);
        region.from_layout = Some(ResolvedClipLayout {
            screen_rect: SceneRect { x: 0.0, y: 0.0, width: 0.5, height: 1.0 },
            ..Default::default()
        });
        let scene = scene_with_regions(vec![region]);
        let just_after = scene.with_scene_layout_at(5.001).unwrap().layout.screen_rect.unwrap();
        assert!(just_after.width < 0.6, "starts near the neighbour: {}", just_after.width);
    }

    #[test]
    fn a_camera_scene_reaches_full_frame_from_a_camera_neighbour_or_from_none() {
        let mut region = scene_region(2.0, 10.0);
        region.full_camera = true;
        let scene = scene_with_regions(vec![region.clone()]);
        let at = |s: &Scene, t: f32| s.with_scene_layout_at(t).unwrap().layout.scene_full_camera;
        assert_eq!(at(&scene, 6.0), 1.0);
        assert!(at(&scene, 2.05) < 1.0);

        region.full_camera = false;
        region.from_full_camera = true;
        region.from_layout = Some(stack());
        let leaving_camera = scene_with_regions(vec![region]);
        assert!(at(&leaving_camera, 2.001) > 0.9, "starts with the camera still full");
        assert_eq!(at(&leaving_camera, 6.0), 0.0);
    }

    #[test]
    fn a_camera_absent_from_a_scene_shrinks_into_its_own_centre() {
        let mut to = stack();
        to.webcam_rect = Some(SceneRect { x: 0.5, y: 0.5, width: 0.0, height: 0.0 });
        let scene = scene_with_regions(vec![SceneCameraFullscreenRegion {
            start_sec: 0.5,
            end_sec: 10.0,
            layout: Some(to),
            ..Default::default()
        }]);
        let camera = scene.with_scene_layout_at(0.55).unwrap().layout.webcam_rect.unwrap();
        assert!(camera.x > 0.8 && camera.x < 0.85, "stays around the corner: {}", camera.x);
        assert_eq!(scene.with_scene_layout_at(6.0).unwrap().layout.webcam_rect.unwrap().width, 0.0);
    }

    use super::*;

    /// lui. Sans ce défaut, ouvrir un projet fait par une version antérieure échouerait au
    /// parse au lieu de simplement ne rien tenir (issue #560).
    
    #[test]
    fn parses_a_minimal_scene_json() {
        let json = r##"{
            "clips": [{"screenPath":"/s.mp4","webcamPath":"/w.mp4","sourceStartSec":0,"sourceEndSec":4,"webcamOffsetSec":0,"hasAudio":true}],
            "layout": {"preset":"picture-in-picture","webcamSize":1.5,"webcamShape":"circle","webcamMirror":true,"webcamPosition":null,"webcamReactiveZoom":false},
            "effects": {"padding":0.5,"blur":true,"shadow":0.8,"roundnessFrac":0.0222,"motionBlur":0.0},
            "background": {"kind":"gradient","angleDeg":135,"stops":["#eaebed","#bcc0c6"]},
            "zoomRegions": [{"clipIndex":0,"startSec":1.0,"endSec":3.0,"scale":2.0,"focusX":0.5,"focusY":0.3,"rotation":"iso"}],
            "speedRegions": [{"clipIndex":0,"startSec":1.0,"endSec":2.0,"speed":2.0}],
            "cursor": {"show":true,"size":1,"smoothing":0.5,"motionBlur":0.2,"clickBounce":1,"clipToBounds":false,"theme":"default"},
            "cropByClip": [null],
            "output": {"width":1920,"height":1080,"fps":null}
        }"##;
        let scene = Scene::from_json(json).expect("parse");
        assert_eq!(scene.clips.len(), 1);
        assert_eq!(scene.clips[0].screen_path, "/s.mp4");
        assert_eq!(scene.layout.preset, "picture-in-picture");
        assert!(scene.layout.webcam_mirror);
        assert!((scene.effects.roundness_frac - 0.0222).abs() < 1e-6);
        // L'ancien interrupteur `true` se lit comme la force qu'il dessinait.
        assert_eq!(scene.effects.blur, 0.5);
        let amount: SceneEffects = serde_json::from_str(
            r#"{"padding":0,"blur":0.3,"shadow":0,"roundnessFrac":0,"motionBlur":0}"#,
        )
        .unwrap();
        assert_eq!(amount.blur, 0.3);
        match scene.background {
            SceneBackground::Gradient { angle_deg, ref stops, ref offsets, motion } => {
                assert_eq!(angle_deg, 135.0);
                assert_eq!(stops.len(), 2);
                assert!(offsets.is_empty(), "une scène sans offsets reste lisible");
                assert_eq!(motion, WallpaperMotion::None);
            }
            _ => panic!("expected gradient"),
        }
        assert_eq!(scene.zoom_regions[0].scale, 2.0);
        assert_eq!(scene.zoom_regions[0].clip_index, Some(0));
        assert_eq!(scene.speed_regions[0].speed, 2.0);
        assert!(scene.clips[0].has_audio);
        assert_eq!(scene.crop_by_clip.len(), 1);
        assert_eq!(scene.output.width, 1920);
    }

    #[test]
    fn the_frame_defaults_to_none_and_tolerates_an_unknown_value() {
        let effects = |frame: &str| -> SceneEffects {
            serde_json::from_str(&format!(
                r#"{{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0{frame}}}"#
            ))
            .expect("parse effects")
        };
        assert_eq!(effects("").frame, SceneFrame::None);
        assert_eq!(effects(r#","frame":"none""#).frame, SceneFrame::None);
        assert_eq!(effects(r#","frame":"window""#).frame, SceneFrame::Window);
        // Les trois appareils modelés (mode 17).
        assert_eq!(effects(r#","frame":"laptop""#).frame, SceneFrame::Laptop);
        assert_eq!(effects(r#","frame":"phone""#).frame, SceneFrame::Phone);
        assert_eq!(effects(r#","frame":"monitor""#).frame, SceneFrame::Monitor);
        // Un cadre d'une version plus récente de l'app : pas de cadre, mais la scène se lit.
        assert_eq!(effects(r#","frame":"holo-visor""#).frame, SceneFrame::None);
    }

    /// Le thème est un réglage à part, qui vaut pour TOUS les cadres. Les deux anciennes valeurs
    /// le portaient dans le cadre : elles se ramènent au chrome de fenêtre et imposent leur
    /// thème, donc un projet qui n'a pas été migré rend encore ce qu'il rendait.
    #[test]
    fn the_frame_theme_is_its_own_setting_and_the_old_values_still_carry_theirs() {
        let effects = |extra: &str| -> SceneEffects {
            serde_json::from_str(&format!(
                r#"{{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0{extra}}}"#
            ))
            .expect("parse effects")
        };
        assert_eq!(effects("").frame_theme, SceneFrameTheme::Light);
        assert_eq!(effects(r#","frameTheme":"light""#).frame_theme, SceneFrameTheme::Light);
        assert_eq!(effects(r#","frameTheme":"dark""#).frame_theme, SceneFrameTheme::Dark);
        // Valeur inconnue : le thème sombre est la dernière variante, donc `other` y tombe. Ce
        // n'est pas gênant — un thème inconnu n'existe pas, et la scène se lit.
        assert_eq!(effects(r#","frameTheme":"neon""#).frame_theme, SceneFrameTheme::Dark);

        for (value, theme) in
            [("window-light", SceneFrameTheme::Light), ("window-dark", SceneFrameTheme::Dark)]
        {
            let e = effects(&format!(r#","frame":"{value}""#));
            assert_eq!(e.frame.resolved(), SceneFrame::Window, "{value}");
            assert_eq!(e.frame.theme_override(), Some(theme), "{value}");
            // Et le thème du projet ne les touche pas : elles disent déjà le leur.
            let forced = effects(&format!(r#","frame":"{value}","frameTheme":"dark""#));
            assert_eq!(forced.frame.theme_override(), Some(theme), "{value} sous un thème forcé");
        }
        // Un cadre normal, lui, suit le réglage.
        assert_eq!(effects(r#","frame":"window""#).frame.theme_override(), None);
        assert_eq!(effects(r#","frame":"laptop""#).frame.theme_override(), None);
    }

    #[test]
    fn a_click_sound_payload_reads_the_apps_camel_case_names() {
        let clicks: SceneClickSound = serde_json::from_str(
            r#"{"downPath":"/u/click-down.wav","upPath":"/u/click-up.wav","hits":[
                {"timeSec":2.5,"gain":0.7,"release":true},{"timeSec":4.0}]}"#,
        )
        .unwrap();
        assert_eq!(clicks.down_path, "/u/click-down.wav");
        assert_eq!(clicks.hits.len(), 2);
        assert_eq!(clicks.hits[0].time_sec, 2.5);
        assert!(clicks.hits[0].release);
        // A hit that carries no level is a full-strength press.
        assert_eq!(clicks.hits[1].gain, 1.0);
        // And a scene from before the field reads as no hits, not as a parse failure.
        assert!(SceneClickSound::default().hits.is_empty());
        assert!(serde_json::from_str::<SceneClickSound>("{}").unwrap().hits.is_empty());
    }

    #[test]
    fn parses_color_and_image_backgrounds() {
        let color = r##"{"clips":[],"layout":{"preset":"no-webcam","webcamSize":1,"webcamShape":"rectangle","webcamMirror":false,"webcamPosition":null,"webcamReactiveZoom":false},"effects":{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0},"background":{"kind":"color","color":"#123456"},"zoomRegions":[],"cursor":{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"},"cropByClip":[],"output":{"width":1280,"height":720,"fps":30}}"##;
        let s = Scene::from_json(color).expect("parse color");
        match s.background {
            SceneBackground::Color { ref color } => assert_eq!(color, "#123456"),
            _ => panic!("expected color"),
        }
        assert_eq!(s.output.fps, Some(30.0));
    }

    #[test]
    fn wallpaper_motion_parses_and_tolerates_an_unknown_value() {
        let motion_of = |json: &str| match serde_json::from_str::<SceneBackground>(json).expect("parse") {
            SceneBackground::Gradient { motion, .. }
            | SceneBackground::Image { motion, .. } => motion,
            _ => panic!("expected gradient or image"),
        };
        let g: fn(&str) -> String =
            |m| format!(r##"{{"kind":"gradient","angleDeg":90,"stops":["#000","#fff"]{m}}}"##);
        let i: fn(&str) -> String =
            |m| format!(r#"{{"kind":"image","path":"/wallpapers/wallpaper1.jpg"{m}}}"#);
        for bg in [g, i] {
            assert_eq!(motion_of(&bg("")), WallpaperMotion::None);
            assert_eq!(motion_of(&bg(r#","motion":"drift""#)), WallpaperMotion::Drift);
            assert_eq!(motion_of(&bg(r#","motion":"aurora""#)), WallpaperMotion::Aurora);
            assert_eq!(motion_of(&bg(r#","motion":"waves""#)), WallpaperMotion::Waves);
            assert_eq!(motion_of(&bg(r#","motion":"plasma""#)), WallpaperMotion::None);
        }
    }

    #[test]
    fn parses_webcam_rect_payload() {
        // webcamRect est une fraction 0..1 du cadre de sortie ; sa présence doit désactiver
        // le fallback `preset_placements` Rust côté `compose_frame` (voir `compositor.rs`).
        let json = r##"{
            "clips": [],
            "layout": {
                "preset": "picture-in-picture",
                "webcamSize": 0.25,
                "webcamShape": "rounded",
                "webcamMirror": false,
                "webcamPosition": null,
                "webcamReactiveZoom": false,
                "webcamRect": { "x": 0.8125, "y": 0.8125, "width": 0.1666667, "height": 0.1666667 }
            },
            "effects": {"padding": 0, "blur": false, "shadow": 0, "roundnessFrac": 0.0222, "motionBlur": 0},
            "background": {"kind":"color","color":"#000000"},
            "zoomRegions": [],
            "cursor": {"show": true, "size": 1, "smoothing": 0, "motionBlur": 0, "clickBounce": 1, "clipToBounds": false, "theme": "default"},
            "cropByClip": [],
            "output": {"width": 1920, "height": 1080, "fps": null}
        }"##;
        let s = Scene::from_json(json).expect("parse w/ webcamRect");
        let r = s
            .layout
            .webcam_rect
            .expect("webcam_rect doit être présent pour ce payload");
        // bornes + ratio cohérent avec `computeCompositeLayout` (TS) pour le preset PiP @25%.
        assert!((0.0..=1.0).contains(&r.x) && (0.0..=1.0).contains(&r.y));
        assert!(r.width > 0.0 && r.width <= 1.0);
        assert!((r.width - r.height).abs() < 1e-5);
    }

    #[test]
    fn webcam_rect_field_optional_in_payload() {
        // L'ancien payload sans `webcamRect` doit toujours parser sans erreur (le champ est
        // `#[serde(default)]`) ; `webcam_rect` est alors None → fallback `preset_placements`.
        let json = r##"{"clips":[],"layout":{"preset":"picture-in-picture","webcamSize":1,"webcamShape":"rectangle","webcamMirror":false,"webcamPosition":null,"webcamReactiveZoom":false},"effects":{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0},"background":{"kind":"color","color":"#000000"},"zoomRegions":[],"cursor":{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"},"cropByClip":[],"output":{"width":1920,"height":1080,"fps":null}}"##;
        let s = Scene::from_json(json).expect("parse sans webcam_rect");
        assert!(s.layout.webcam_rect.is_none());
        assert_eq!(s.layout.preset, "picture-in-picture");
        assert!(s.webcam_effect.is_none());
    }

    #[test]
    fn webcam_effect_maps_each_mode_to_its_shader_code() {
        let scene_with = |effect: &str| {
            let json = format!(
                r##"{{"clips":[],"layout":{{"preset":"picture-in-picture","webcamSize":1,"webcamShape":"rectangle","webcamMirror":false,"webcamPosition":null,"webcamReactiveZoom":false}},"effects":{{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0}},"background":{{"kind":"color","color":"#000000"}},"zoomRegions":[],"cursor":{{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"}},"cropByClip":[],"output":{{"width":1920,"height":1080,"fps":null}},"webcamEffect":{}}}"##,
                effect
            );
            Scene::from_json(&json).expect("parse avec webcamEffect").webcam_effect.expect("présent")
        };

        assert_eq!(scene_with(r#"{"mode":"none"}"#).shader_code(), 0.0);
        assert_eq!(scene_with(r#"{"mode":"transparent"}"#).shader_code(), 1.0);
        assert_eq!(scene_with(r#"{"mode":"blur","blurIntensity":0.75}"#).shader_code(), 2.0);
        assert_eq!(scene_with(r#"{"mode":"custom"}"#).shader_code(), 3.0);
        // Un mode inconnu (document trafiqué, schéma futur) ne doit pas allumer un effet.
        assert_eq!(scene_with(r#"{"mode":"hologram"}"#).shader_code(), 0.0);

        let blur = scene_with(r#"{"mode":"blur","blurIntensity":0.75}"#);
        assert_eq!(blur.blur_intensity, 0.75);
        // `blurIntensity` absent => 0, pas une erreur de parse.
        assert_eq!(scene_with(r#"{"mode":"blur"}"#).blur_intensity, 0.0);

        let custom =
            scene_with(r##"{"mode":"custom","background":{"kind":"color","color":"#ff0080"}}"##);
        match custom.background {
            Some(SceneBackground::Color { color }) => assert_eq!(color, "#ff0080"),
            other => panic!("attendu un fond couleur, obtenu {other:?}"),
        }
    }
}

#[cfg(test)]
mod annotation_tests {
    use super::*;

    /// Enveloppe minimale valide + les annotations passées en paramètre.
    fn scene_json(annotations: &str) -> String {
        format!(
            r##"{{"clips":[],"layout":{{"preset":"no-webcam","webcamSize":1,"webcamShape":"rectangle","webcamMirror":false,"webcamPosition":null,"webcamReactiveZoom":false}},"effects":{{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0}},"background":{{"kind":"color","color":"#000000"}},"zoomRegions":[],"annotations":{annotations},"cursor":{{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"}},"cropByClip":[],"output":{{"width":1920,"height":1080,"fps":30}}}}"##
        )
    }

    #[test]
    fn an_older_payload_without_annotations_still_parses() {
        // `#[serde(default)]` : tout JSON produit avant ce champ doit continuer à charger.
        let json = scene_json("[]").replace(r#""annotations":[],"#, "");
        let scene = Scene::from_json(&json).expect("parse sans annotations");
        assert!(scene.annotations.is_empty());
    }

    #[test]
    fn parses_a_text_annotation_with_its_style() {
        let json = scene_json(
            r##"[{"id":"ann1","clipIndex":0,"startSec":1.0,"endSec":3.0,"kind":"text","x":0.25,"y":0.5,"w":0.4,"h":0.1,"zIndex":2,"text":{"content":"Bonjour","color":"#ffffff","backgroundColor":"transparent","fontSizeRel":0.0296,"fontFamily":"Inter","fontWeight":"bold","fontStyle":"normal","textDecoration":"none","textAlign":"center","animation":"fade"}}]"##,
        );
        let scene = Scene::from_json(&json).expect("parse texte");
        let ann = &scene.annotations[0];
        assert_eq!(ann.kind, "text");
        assert_eq!(ann.clip_index, Some(0));
        assert_eq!(ann.z_index, 2);
        assert!((ann.x - 0.25).abs() < 1e-6 && (ann.h - 0.1).abs() < 1e-6);
        let text = ann.text.as_ref().expect("payload texte");
        assert_eq!(text.content, "Bonjour");
        assert_eq!(text.text_align, "center");
        assert_eq!(text.animation.as_deref(), Some("fade"));
        assert!(ann.figure.is_none() && ann.blur.is_none());
    }

    #[test]
    fn a_text_asks_for_a_fallback_font_only_when_it_carries_the_key() {
        let text_json = |extra: &str| {
            scene_json(&format!(
                r##"[{{"id":"ann1","startSec":0.0,"endSec":1.0,"kind":"text","x":0.1,"y":0.1,"w":0.5,"h":0.1,"zIndex":0,"text":{{"content":"Bonjour","color":"#ffffff","backgroundColor":"transparent","fontSizeRel":0.03,"fontFamily":"CF Asty Std Black",{extra}"fontWeight":"bold","fontStyle":"normal","textDecoration":"none","textAlign":"center"}}}}]"##
            ))
        };
        let font_fallback = |json: &str| {
            let scene = Scene::from_json(json).expect("parse texte");
            scene.annotations[0].text.as_ref().expect("payload texte").font_fallback.clone()
        };
        assert_eq!(
            font_fallback(&text_json(r#""fontFallback":"Geologica Black","#)).as_deref(),
            Some("Geologica Black")
        );
        // An older payload (and every annotation, which never sends it) has none.
        assert_eq!(font_fallback(&text_json("")), None);
    }

    #[test]
    fn a_text_can_ask_for_the_difference_blend() {
        let text_json = |extra: &str| {
            scene_json(&format!(
                r##"[{{"id":"ann1","startSec":0.0,"endSec":1.0,"kind":"text","x":0.1,"y":0.1,"w":0.5,"h":0.1,"zIndex":0,"text":{{"content":"Bonjour","color":"#ffffff","backgroundColor":"transparent","fontSizeRel":0.03,"fontFamily":"Inter",{extra}"fontWeight":"bold","fontStyle":"normal","textDecoration":"none","textAlign":"center"}}}}]"##
            ))
        };
        let blend = |json: &str| {
            let scene = Scene::from_json(json).expect("parse texte");
            scene.annotations[0].text.as_ref().expect("payload texte").blend.clone()
        };
        assert_eq!(blend(&text_json(r#""blend":"difference","#)).as_deref(), Some("difference"));
        assert_eq!(blend(&text_json("")), None);
    }

    #[test]
    fn a_run_can_name_a_fallback_family() {
        let text_json = |run: &str| {
            scene_json(&format!(
                r##"[{{"id":"ann1","startSec":0.0,"endSec":1.0,"kind":"text","x":0.1,"y":0.1,"w":0.5,"h":0.1,"zIndex":0,"text":{{"content":"AB CD","color":"#ffffff","backgroundColor":"transparent","fontSizeRel":0.03,"fontFamily":"Inter","fontWeight":"bold","fontStyle":"normal","textDecoration":"none","textAlign":"center","runs":[{{"start":3,"len":2{run}}}]}}}}]"##
            ))
        };
        let fallback = |json: &str| {
            let scene = Scene::from_json(json).expect("parse texte");
            scene.annotations[0].text.as_ref().expect("payload texte").runs[0].font_fallback.clone()
        };
        assert_eq!(
            fallback(&text_json(r#","fontFamily":"Nope","fontFallback":"Geologica Black""#)).as_deref(),
            Some("Geologica Black")
        );
        assert_eq!(fallback(&text_json(r#","fontFamily":"Nope""#)), None);
    }

    #[test]
    fn a_text_carries_the_lengths_of_its_animation_only_when_it_has_them() {
        let text_json = |extra: &str| {
            scene_json(&format!(
                r##"[{{"id":"ann1","startSec":0.0,"endSec":1.0,"kind":"text","x":0.1,"y":0.1,"w":0.5,"h":0.1,"zIndex":0,"text":{{"content":"Bonjour","color":"#ffffff","backgroundColor":"transparent","fontSizeRel":0.03,"fontFamily":"Inter",{extra}"fontWeight":"bold","fontStyle":"normal","textDecoration":"none","textAlign":"center","animation":"fade"}}}}]"##
            ))
        };
        let lengths = |json: &str| {
            let scene = Scene::from_json(json).expect("parse texte");
            let text = scene.annotations[0].text.as_ref().expect("payload texte").clone();
            (text.animation_ms, text.animation_out_ms)
        };
        assert_eq!(
            lengths(&text_json(r#""animationMs":266.7,"animationOutMs":200,"#)),
            (Some(266.7), Some(200.0))
        );
        // A zero is a length (no motion at that end), not an absent one.
        assert_eq!(
            lengths(&text_json(r#""animationMs":266.7,"animationOutMs":0,"#)),
            (Some(266.7), Some(0.0))
        );
        // An older payload (and every annotation, which never sends them) has none: the
        // animation keeps its 700 ms in and 300 ms out.
        assert_eq!(lengths(&text_json("")), (None, None));
    }

    /// Le rect écran arbitraire des tests d'ancrage : décalé ET rétréci, comme un
    /// écran que le padding a rentré dans le cadre.
    const PADDED_SCREEN: [f32; 4] = [0.1, 0.1, 0.8, 0.8];

    fn annotation_with_space(space: &str) -> SceneAnnotation {
        let json = scene_json(&format!(
            r##"[{{"id":"a","startSec":0.0,"endSec":1.0,"kind":"text",{space}"x":0.25,"y":0.5,"w":0.4,"h":0.1,"zIndex":0}}]"##
        ));
        Scene::from_json(&json)
            .expect("parse annotation")
            .annotations
            .into_iter()
            .next()
            .expect("une annotation")
    }

    #[test]
    fn an_annotation_without_a_space_still_measures_against_the_screen_rect() {
        // Le champ est arrivé après coup : tout payload existant — et toute annotation,
        // qui n'en envoie jamais — doit garder l'ancrage historique.
        let ann = annotation_with_space("");
        assert!(ann.space.is_none());
        assert_eq!(ann.anchor_rect(PADDED_SCREEN), PADDED_SCREEN);
    }

    #[test]
    fn a_frame_space_annotation_measures_against_the_output_frame() {
        // C'est tout l'objet de l'issue #396 : le sous-titre ne bouge pas quand le
        // padding rentre l'écran, parce qu'il ne mesure plus l'écran.
        let ann = annotation_with_space(r#""space":"frame","#);
        assert_eq!(ann.space.as_deref(), Some("frame"));
        assert_eq!(ann.anchor_rect(PADDED_SCREEN), [0.0, 0.0, 1.0, 1.0]);
        // Et il tombe au même endroit quel que soit le rect écran.
        assert_eq!(ann.anchor_rect([0.3, 0.3, 0.4, 0.4]), ann.anchor_rect(PADDED_SCREEN));
    }

    #[test]
    fn an_unknown_space_falls_back_instead_of_failing_the_whole_scene() {
        // La raison du `Option<String>` : serde refuserait une variante inconnue d'une
        // enum unitaire et ferait échouer `from_json` EN ENTIER, donc un binaire plus
        // ancien perdrait la scène complète pour un mot qu'il ne connaît pas.
        let ann = annotation_with_space(r#""space":"safe-area","#);
        assert_eq!(ann.anchor_rect(PADDED_SCREEN), PADDED_SCREEN);
        // Un null explicite doit passer par la même porte.
        let nulled = annotation_with_space(r#""space":null,"#);
        assert!(nulled.space.is_none());
        assert_eq!(nulled.anchor_rect(PADDED_SCREEN), PADDED_SCREEN);
    }

    #[test]
    fn parses_figure_and_blur_payloads() {
        let json = scene_json(
            r##"[{"id":"f","startSec":0.0,"endSec":1.0,"kind":"figure","x":0.1,"y":0.1,"w":0.2,"h":0.2,"zIndex":0,"figure":{"direction":"up-left","color":"#34B27B","strokeWidth":6}},
                 {"id":"b","startSec":0.0,"endSec":1.0,"kind":"blur","x":0.0,"y":0.0,"w":0.5,"h":0.5,"zIndex":1,"blur":{"style":"mosaic","shape":"freehand","color":"black","intensity":8,"blockSize":16,"freehandPoints":[{"x":0.1,"y":0.2},{"x":0.3,"y":0.4}]}}]"##,
        );
        let scene = Scene::from_json(&json).expect("parse figure+blur");
        let figure = scene.annotations[0].figure.as_ref().expect("payload figure");
        assert_eq!(figure.direction, "up-left");
        assert!((figure.stroke_width - 6.0).abs() < 1e-6);
        let blur = scene.annotations[1].blur.as_ref().expect("payload blur");
        assert_eq!(blur.shape, "freehand");
        let points = blur.freehand_points.as_ref().expect("points");
        assert_eq!(points.len(), 2);
        assert!((points[1].x - 0.3).abs() < 1e-6);
    }

    #[test]
    fn for_clip_window_keeps_only_the_annotations_of_the_composed_clip() {
        // Même règle que les zoom/speed/camera regions : `clipIndex` décide seul quand il est là.
        // `under-trim` porte des temps hors fenêtre EXPRÈS (il vit sous une coupe) et doit donc
        // survivre : le dessin est ensuite borné par `startSec`/`endSec`, jamais atteints par un
        // export. Cf. issue #216.
        let json = scene_json(
            r##"[{"id":"keep","clipIndex":0,"startSec":1.0,"endSec":2.0,"kind":"figure","x":0,"y":0,"w":0.1,"h":0.1,"zIndex":0},
                 {"id":"other-clip","clipIndex":1,"startSec":1.0,"endSec":2.0,"kind":"figure","x":0,"y":0,"w":0.1,"h":0.1,"zIndex":0},
                 {"id":"under-trim","clipIndex":0,"underTrim":true,"startSec":50.0,"endSec":51.0,"kind":"figure","x":0,"y":0,"w":0.1,"h":0.1,"zIndex":0}]"##,
        );
        let scene = Scene::from_json(&json).expect("parse");
        let filtered = scene.for_clip_window(0, 0.0, 10.0);
        assert_eq!(
            filtered.annotations.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            vec!["keep", "under-trim"]
        );
    }

    /// A camera on its side: each clip carries the clockwise quarter turns that make its camera
    /// file's picture upright (`webcamRotation`) and its screen path's (`screenRotation`; a
    /// camera-only take is decoded there). Every scene written before them has neither, which is 0.
    #[test]
    fn clip_rotations_arrive_from_the_scene_json_and_default_to_none() {
        let json = scene_json("[]").replace(
            r#""clips":[]"#,
            r#""clips":[{"screenPath":"/s.mp4","webcamPath":"/w.mov","sourceStartSec":0,"sourceEndSec":10,"webcamOffsetSec":0,"webcamRotation":90},
                        {"screenPath":"/h.mov","webcamPath":"","sourceStartSec":0,"sourceEndSec":10,"webcamOffsetSec":0,"screenRotation":270},
                        {"screenPath":"/s.mp4","webcamPath":"/w.mov","sourceStartSec":0,"sourceEndSec":10,"webcamOffsetSec":0,"webcamRotation":180,"screenRotation":90},
                        {"screenPath":"/s.mp4","webcamPath":"/w.mov","sourceStartSec":0,"sourceEndSec":10,"webcamOffsetSec":0}]"#,
        );
        let scene = Scene::from_json(&json).expect("parse");
        let turns: Vec<(u16, u16)> =
            scene.clips.iter().map(|c| (c.webcam_rotation, c.screen_rotation)).collect();
        assert_eq!(turns, vec![(90, 0), (0, 270), (180, 90), (0, 0)]);
    }

    /// The camera's zooms and each clip's face track arrive from the scene JSON, and the camera's
    /// zooms are narrowed to the composed clip by the same rule as the screen's.
    #[test]
    fn camera_zooms_and_face_tracks_parse_and_follow_the_composed_clip() {
        let zoom = |id: &str, clip: usize| {
            format!(r#"{{"id":"{id}","clipIndex":{clip},"startSec":1.0,"endSec":2.0,"scale":1.8,"focusX":0.5,"focusY":0.4,"focusMode":"face","rotation":null}}"#)
        };
        let json = scene_json("[]")
            .replace(
                r#""clips":[]"#,
                r#""clips":[{"screenPath":"/s.mp4","webcamPath":"/w.mp4","sourceStartSec":0,"sourceEndSec":10,"webcamOffsetSec":0,"faceTrack":[[0,0.3,0.4],[2,0.7,0.4]]},
                            {"screenPath":"/s.mp4","webcamPath":"/w.mp4","sourceStartSec":0,"sourceEndSec":10,"webcamOffsetSec":0}]"#,
            )
            .replace(
                r#""zoomRegions":[]"#,
                &format!(r#""zoomRegions":[],"cameraZoomRegions":[{},{}]"#, zoom("mine", 0), zoom("other", 1)),
            );
        let scene = Scene::from_json(&json).expect("parse");
        assert_eq!(scene.clips[0].face_track, vec![[0.0, 0.3, 0.4], [2.0, 0.7, 0.4]]);
        assert!(scene.clips[1].face_track.is_empty(), "absent: no track");
        assert_eq!(scene.camera_zoom_regions[0].focus_mode.as_deref(), Some("face"));
        let filtered = scene.for_clip_window(0, 0.0, 10.0);
        assert_eq!(
            filtered.camera_zoom_regions.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            vec!["mine"]
        );
        // Absent from every scene written before this.
        assert!(Scene::from_json(&scene_json("[]")).expect("parse").camera_zoom_regions.is_empty());
    }

    #[test]
    fn for_clip_window_still_falls_back_to_window_overlap_without_a_clip_index() {
        // Vieux payload : rien ne dit à quel clip la région appartient, le chevauchement de
        // fenêtre reste la seule réponse disponible. C'est le REPLI, pas une seconde condition.
        let json = scene_json(
            r##"[{"id":"in-window","startSec":1.0,"endSec":2.0,"kind":"figure","x":0,"y":0,"w":0.1,"h":0.1,"zIndex":0},
                 {"id":"out-of-window","startSec":50.0,"endSec":51.0,"kind":"figure","x":0,"y":0,"w":0.1,"h":0.1,"zIndex":0}]"##,
        );
        let scene = Scene::from_json(&json).expect("parse");
        let filtered = scene.for_clip_window(0, 0.0, 10.0);
        assert_eq!(
            filtered.annotations.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            vec!["in-window"]
        );
    }
}

#[cfg(test)]
mod pip_animation_tests {
    use super::pip_animation;

    #[test]
    fn a_press_lands_small_overshoots_and_leaves_by_fading() {
        // 1 s in and out, from 2 s to 8 s.
        let (alpha, scale, _, _) = pip_animation("press", 2.0, 2.0, 8.0, 1000.0);
        assert_eq!(alpha, 0.0);
        assert!((scale - 0.82).abs() < 1e-4);
        let overshoot = (0..=100)
            .map(|i| pip_animation("press", 2.0 + i as f32 / 100.0, 2.0, 8.0, 1000.0).1)
            .fold(0.0f32, f32::max);
        assert!(overshoot > 1.0, "{overshoot}");
        let (alpha, scale, _, _) = pip_animation("press", 5.0, 2.0, 8.0, 1000.0);
        assert_eq!((alpha, scale), (1.0, 1.0));
        assert!(pip_animation("press", 7.8, 2.0, 8.0, 1000.0).0 < 1.0);
    }

    #[test]
    fn a_fade_runs_in_over_its_length_and_out_over_the_same() {
        // start 2 s, end 8 s, 1 s way in and out.
        assert_eq!(pip_animation("fade", 2.0, 2.0, 8.0, 1000.0).0, 0.0);
        let mid = pip_animation("fade", 2.5, 2.0, 8.0, 1000.0).0;
        assert!(mid > 0.0 && mid < 1.0);
        assert_eq!(pip_animation("fade", 5.0, 2.0, 8.0, 1000.0).0, 1.0);
        assert_eq!(pip_animation("fade", 8.0, 2.0, 8.0, 1000.0).0, 0.0);
        assert!(pip_animation("fade", 7.7, 2.0, 8.0, 1000.0).0 < 1.0);
    }

    #[test]
    fn pop_scales_and_slides_travel() {
        let (alpha, scale, dx, dy) = pip_animation("pop", 2.0, 2.0, 8.0, 1000.0);
        assert_eq!((alpha, dx, dy), (0.0, 0.0, 0.0));
        assert!((scale - 0.8).abs() < 1e-6);
        assert!(pip_animation("slide-up", 2.0, 2.0, 8.0, 1000.0).3 > 0.0);
        assert!(pip_animation("slide-left", 2.0, 2.0, 8.0, 1000.0).2 < 0.0);
        assert!(pip_animation("slide-right", 2.0, 2.0, 8.0, 1000.0).2 > 0.0);
        // Settled, nothing is displaced.
        assert_eq!(pip_animation("slide-up", 5.0, 2.0, 8.0, 1000.0), (1.0, 1.0, 0.0, 0.0));
    }

    #[test]
    fn none_unknown_and_zero_length_leave_it_alone() {
        for kind in ["none", "", "wobble"] {
            assert_eq!(pip_animation(kind, 2.0, 2.0, 8.0, 1000.0), (1.0, 1.0, 0.0, 0.0));
        }
        assert_eq!(pip_animation("fade", 2.0, 2.0, 8.0, 0.0), (1.0, 1.0, 0.0, 0.0));
    }
}
