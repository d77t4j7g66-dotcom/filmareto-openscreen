//! Portrait and rotated cameras, end to end, with real pixels: a test card (`scripts/
//! make-portrait-test-clips.sh`: a red arrow pointing up in the upper half, TOP above it, a green
//! L disc at the left and a blue R disc at the right, a white square moving along the bottom) is
//! rendered through the export's own walk (`timeline_walk::render_frames`, the frames getFrames
//! shows) and encoded by the MP4 export itself (`pipeline::run_composited_multi`, what the
//! addon's `exportMulti` runs), and TOP must be at the top.
//!
//! The clips: a portrait 1080x1920 HEVC file (a DJI Pocket 4P), the card stored sideways in a
//! 1920x1080 frame (a camera on its side) in HEVC and HEVC Main 10, and the sideways frames with a
//! -90 container tag (a phone clip). The sideways files need a turn of 90 clockwise; the tagged
//! one needs none (its tag does the work), and a user turn adds to the tag.
//!
//! Checked on each frame, against the card's own geometry: the red arrow's centroid well into the
//! upper part of the picture and horizontally centred (upright), L left of R at one height (not
//! mirrored, not turned), and both discs round (undistorted: a squash or stretch of about 5% or
//! more fails). Where the picture is pillarboxed in the frame (a portrait picture in a 16:9
//! output), its box is a real measurement and must also be 9:16. Where it fills the frame or a box
//! the layout sets (9:16 output, Full Camera, PiP), that box says nothing about the picture, so
//! only the discs catch a distortion there.
//!
//! macOS only: the decoders of the other platforms do not turn frames. Needs ffmpeg (libx264,
//! libx265 with Main 10, `-display_rotation`), ffprobe and python3 with Pillow to make the clips,
//! and a Metal device. The clip script probes those up front; when one is missing (its exit code
//! 3) every test here prints why and passes. Any other script failure also skips, loudly, unless
//! `OPENSCREEN_E2E_STRICT=1`, which turns it into a failure.
//!
//! ```sh
//! cd crates && cargo test -p openscreen-compositor --test portrait_camera_e2e -- --nocapture
//! ```
//!
//! `OPENSCREEN_E2E_DUMP=<dir>` also writes every checked frame there as a PPM, to look at.

#![cfg(target_os = "macos")]

mod common;

use openscreen_compositor::compositor::{live_params_from_scene, Compositor};
use openscreen_compositor::config::{self, Cfg};
use openscreen_compositor::d3d::Gpu;
use openscreen_compositor::pipeline::{self, ClipSource, ExportCodec, ExportParams};
use openscreen_compositor::scene::Scene;
use openscreen_compositor::timeline_walk::render_frames;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

const FPS: i32 = 30;
const CLIP_SEC: f64 = 2.0;

// ---------------------------------------------------------------------------------------------
// The clips

struct Clips {
    dir: PathBuf,
}

impl Clips {
    fn path(&self, name: &str) -> String {
        self.dir.join(name).to_string_lossy().into_owned()
    }
}

const PORTRAIT: &str = "portrait_1080x1920_hevc.mov";
const SIDEWAYS: &str = "sideways_1920x1080_hevc.mov";
const SIDEWAYS_10: &str = "sideways_1920x1080_main10.mov";
const TAGGED: &str = "tagged_minus90_hevc.mov";
const SCREEN: &str = "screen_1920x1080_h264.mp4";

/// Made once per run by the repo's script, in the temp dir (the script skips the work when they
/// are current). `Err(reason)` when they cannot be made here: a missing tool or capability (the
/// script's exit code 3), or any other script failure outside strict mode (see the module doc).
fn clips() -> Result<&'static Clips, &'static str> {
    static CLIPS: OnceLock<Result<Clips, String>> = OnceLock::new();
    CLIPS
        .get_or_init(|| {
            let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/make-portrait-test-clips.sh");
            let dir = std::env::temp_dir().join("openscreen-portrait-clips");
            let out = match Command::new("bash").arg(&script).arg(&dir).output() {
                Ok(out) => out,
                Err(e) => return Err(format!("cannot run bash: {e}")),
            };
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            match out.status.code() {
                Some(0) => Ok(Clips { dir }),
                Some(3) => Err(format!("test clips not made here: {stderr}")),
                _ if std::env::var("OPENSCREEN_E2E_STRICT").as_deref() == Ok("1") => panic!(
                    "make-portrait-test-clips.sh failed ({:?}):\n{}{stderr}",
                    out.status,
                    String::from_utf8_lossy(&out.stdout),
                ),
                _ => Err(format!(
                    "!!! make-portrait-test-clips.sh FAILED ({:?}), not a missing tool; set OPENSCREEN_E2E_STRICT=1 to fail on this. stderr:\n{stderr}",
                    out.status
                )),
            }
        })
        .as_ref()
        .map_err(String::as_str)
}

fn gpu() -> Option<Gpu> {
    match Gpu::create(false) {
        Ok(g) => Some(g),
        Err(e) => {
            eprintln!("portrait_camera_e2e: no Metal device ({e:#}) — test skipped");
            None
        }
    }
}

macro_rules! setup {
    () => {{
        let clips = match clips() {
            Ok(clips) => clips,
            Err(why) => {
                eprintln!("portrait_camera_e2e: test skipped — {why}");
                return;
            }
        };
        let Some(gpu) = gpu() else { return };
        (clips, gpu)
    }};
}

// ---------------------------------------------------------------------------------------------
// The scene, as the app sends it to the export

/// Where the camera picture goes.
#[derive(Clone, Copy)]
enum Layout {
    /// A camera-only take: the camera file is the clip's screen path (`screenRotation` turns it).
    CameraTake,
    /// A screen take with a camera file (`webcamRotation` turns it), the camera filling the frame
    /// for the whole clip (a Full Camera span).
    FullCamera,
    /// The same as a picture-in-picture box, rectangle mask, over the flat screen.
    Pip,
}

struct Case<'a> {
    what: &'a str,
    camera: String,
    /// The camera's user turn (`screenRotation` for a camera take, `webcamRotation` otherwise).
    rotation: u16,
    layout: Layout,
    size: (u32, u32),
}

impl Case<'_> {
    fn clip(&self, clips: &Clips) -> ClipSource {
        let (screen, webcam) = match self.layout {
            Layout::CameraTake => (self.camera.clone(), String::new()),
            Layout::FullCamera | Layout::Pip => (clips.path(SCREEN), self.camera.clone()),
        };
        ClipSource {
            screen,
            webcam,
            source_start_sec: 0.0,
            source_end_sec: CLIP_SEC,
            webcam_offset_sec: 0.0,
            has_audio: false,
        }
    }

    fn scene_json(&self, clips: &Clips) -> String {
        let clip = self.clip(clips);
        let (screen_rotation, webcam_rotation) = match self.layout {
            Layout::CameraTake => (self.rotation, 0),
            _ => (0, self.rotation),
        };
        let (w, h) = self.size;
        let (preset, full_camera, webcam_rect) = match self.layout {
            Layout::CameraTake => ("no-webcam", String::new(), "null".to_string()),
            Layout::FullCamera => (
                "picture-in-picture",
                format!(
                    r#""cameraFullscreenRegions":[{{"clipIndex":0,"startSec":0,"endSec":{CLIP_SEC},"continuesBefore":true,"continuesAfter":true}}],"#
                ),
                "null".to_string(),
            ),
            // The box the app's layout resolves for a portrait camera with a rectangle mask: 9:16
            // in pixels, half the frame's height in a 9:16 frame, 80% of it in a 16:9 one.
            Layout::Pip => {
                let box_h = if h > w { 0.5 } else { 0.8 };
                let box_w = box_h * h as f64 * 9.0 / 16.0 / w as f64;
                ("picture-in-picture", String::new(), format!(r#"{{"x":0.1,"y":0.1,"width":{box_w},"height":{box_h}}}"#))
            }
        };
        format!(
            r##"{{"clips":[{{"screenPath":"{screen}","webcamPath":"{webcam}","sourceStartSec":0,"sourceEndSec":{CLIP_SEC},"webcamOffsetSec":0,"hasAudio":false,"screenRotation":{screen_rotation},"webcamRotation":{webcam_rotation}}}],
            {full_camera}
            "layout":{{"preset":"{preset}","webcamSize":1,"webcamShape":"rectangle","webcamMirror":false,"webcamPosition":null,"webcamReactiveZoom":false,"webcamRect":{webcam_rect}}},
            "effects":{{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0}},
            "background":{{"kind":"color","color":"#ff00ff"}},
            "zoomRegions":[],
            "cursor":{{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"}},
            "cropByClip":[null],
            "output":{{"width":{w},"height":{h},"fps":{FPS}}}}}"##,
            screen = clip.screen,
            webcam = clip.webcam,
        )
    }

    /// The compositor and config the addon's MP4 export builds from this scene
    /// (`compositor-view-napi`'s `export_cfg_and_scene` and `ExportMultiTask::compute`).
    fn compositor(&self, clips: &Clips, gpu: &Gpu) -> (Compositor, Cfg) {
        let scene = Scene::from_json(&self.scene_json(clips)).expect("scene");
        let mut cfg = config::all().pop().expect("a config");
        cfg.zoom = false;
        cfg.layout_anim = false;
        cfg.mblur_n = 1;
        cfg.bg_blur = scene.effects.blur;
        cfg.cursor = scene.cursor.show;
        let comp = Compositor::new_sized(gpu, self.size.0, self.size.1).expect("compositor");
        comp.set_live_params(live_params_from_scene(&scene));
        comp.set_scene(Some(scene));
        (comp, cfg)
    }

    /// Output frame `index` of the export walk, RGBA.
    fn render(&self, clips: &Clips, gpu: &Gpu, index: u64) -> Frame {
        let (comp, cfg) = self.compositor(clips, gpu);
        let mut frames = unsafe { render_frames(&[self.clip(clips)], gpu, &comp, &cfg, FPS, &[index]) }
            .unwrap_or_else(|e| panic!("{}: render_frames: {e:#}", self.what));
        assert_eq!(frames.len(), 1, "{}: one frame", self.what);
        let f = frames.remove(0);
        let frame = Frame { w: f.width, h: f.height, rgba: f.rgba };
        frame.dump(&format!("{}_f{index}", self.what));
        frame
    }

    /// The MP4 the export writes for this scene, H.264 at the scene's size and `FPS`.
    fn export_mp4(&self, clips: &Clips, gpu: &Gpu, out: &Path) -> pipeline::Stats {
        let (comp, cfg) = self.compositor(clips, gpu);
        let params = ExportParams {
            width: self.size.0,
            height: self.size.1,
            fps: Some(FPS as u32),
            codec: ExportCodec::H264,
            bit_rate: None,
        };
        pipeline::run_composited_multi(&[self.clip(clips)], &out.to_string_lossy(), gpu, &comp, &cfg, &params, &mut |_| {})
            .unwrap_or_else(|e| panic!("{}: MP4 export: {e:#}", self.what))
    }
}

// ---------------------------------------------------------------------------------------------
// Reading a frame

struct Frame {
    w: u32,
    h: u32,
    rgba: Vec<u8>,
}

#[derive(Clone, Copy, PartialEq)]
enum Ink {
    Red,
    Green,
    Blue,
    /// The card's grey ground (96, 96, 96): marks the extent of the picture.
    Card,
    White,
    Other,
}

fn ink(px: &[u8]) -> Ink {
    let (r, g, b) = (px[0] as i32, px[1] as i32, px[2] as i32);
    if r > 170 && g < 90 && b < 90 {
        Ink::Red
    } else if g > 140 && r < 100 && b < 100 {
        Ink::Green
    } else if b > 160 && r < 100 && g < 130 {
        Ink::Blue
    } else if r > 225 && g > 225 && b > 225 {
        Ink::White
    } else if (r - g).abs() < 18 && (g - b).abs() < 18 && (70..125).contains(&g) {
        Ink::Card
    } else {
        Ink::Other
    }
}

/// Pixels of one ink: count, centroid and bounding box (inclusive).
#[derive(Debug, Default, Clone, Copy)]
struct Blob {
    n: u64,
    cx: f64,
    cy: f64,
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
}

impl Blob {
    fn width(&self) -> f64 {
        (self.x1 - self.x0 + 1) as f64
    }
    fn height(&self) -> f64 {
        (self.y1 - self.y0 + 1) as f64
    }
}

impl Frame {
    fn blob(&self, want: Ink, rows: Option<(u32, u32)>) -> Blob {
        let (mut n, mut sx, mut sy) = (0u64, 0f64, 0f64);
        let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
        let (ra, rb) = rows.unwrap_or((0, self.h));
        for y in ra..rb.min(self.h) {
            for x in 0..self.w {
                let i = ((y * self.w + x) * 4) as usize;
                if ink(&self.rgba[i..i + 4]) == want {
                    n += 1;
                    sx += x as f64;
                    sy += y as f64;
                    x0 = x0.min(x);
                    y0 = y0.min(y);
                    x1 = x1.max(x);
                    y1 = y1.max(y);
                }
            }
        }
        if n == 0 {
            return Blob::default();
        }
        Blob { n, cx: sx / n as f64, cy: sy / n as f64, x0, y0, x1, y1 }
    }

    /// The picture's box: everything that is the card (its ground or one of its marks).
    fn picture(&self) -> Blob {
        let inks = [Ink::Card, Ink::Red, Ink::Green, Ink::Blue];
        let blobs: Vec<Blob> = inks.iter().map(|&k| self.blob(k, None)).filter(|b| b.n > 0).collect();
        assert!(!blobs.is_empty(), "no card in the frame");
        let mut b = blobs[0];
        for o in &blobs[1..] {
            b.x0 = b.x0.min(o.x0);
            b.y0 = b.y0.min(o.y0);
            b.x1 = b.x1.max(o.x1);
            b.y1 = b.y1.max(o.y1);
        }
        b
    }

    fn dump(&self, name: &str) {
        if let Some(dir) = std::env::var_os("OPENSCREEN_E2E_DUMP") {
            let dir = PathBuf::from(dir);
            let _ = std::fs::create_dir_all(&dir);
            let _ = common::write_ppm(&dir.join(format!("{name}.ppm")), &self.rgba, self.w, self.h);
        }
    }
}

/// How the card sits in a frame.
#[derive(Debug, PartialEq, Clone, Copy)]
enum Pose {
    Upright,
    UpsideDown,
    /// Turned a quarter counter-clockwise: TOP points left (a sideways file shown as stored).
    TopLeft,
    /// Turned a quarter clockwise: TOP points right.
    TopRight,
    Unclear,
}

/// Measured from the card's geometry (see the script): the arrow's centroid is 18% of the
/// picture's height above its centre, on the vertical axis; L and R are 68% of its width apart, at
/// one height. Margins of 10% and 5% leave room for scaling and chroma blur, not for a squashed or
/// half-turned picture.
fn pose(frame: &Frame, what: &str) -> (Pose, Blob) {
    let pic = frame.picture();
    let (red, green, blue) = (frame.blob(Ink::Red, None), frame.blob(Ink::Green, None), frame.blob(Ink::Blue, None));
    assert!(red.n > 50 && green.n > 50 && blue.n > 50, "{what}: arrow or discs missing: red {red:?} green {green:?} blue {blue:?}");
    let (pcx, pcy) = ((pic.x0 + pic.x1) as f64 / 2.0, (pic.y0 + pic.y1) as f64 / 2.0);
    let (pw, ph) = (pic.width(), pic.height());
    // Offsets as fractions of the picture's side along that axis.
    let (dx, dy) = ((red.cx - pcx) / pw, (red.cy - pcy) / ph);
    let (lr_x, lr_y) = ((blue.cx - green.cx) / pw, (blue.cy - green.cy) / ph);
    let near = |v: f64| v.abs() < 0.05;
    let p = if dy < -0.10 && near(dx) && lr_x > 0.3 && near(lr_y) {
        Pose::Upright
    } else if dy > 0.10 && near(dx) && lr_x < -0.3 && near(lr_y) {
        Pose::UpsideDown
    } else if dx < -0.10 && near(dy) && lr_y < -0.3 && near(lr_x) {
        Pose::TopLeft
    } else if dx > 0.10 && near(dy) && lr_y > 0.3 && near(lr_x) {
        Pose::TopRight
    } else {
        Pose::Unclear
    };
    eprintln!(
        "{what}: {p:?} — picture {}x{} at ({}, {}), arrow offset ({dx:+.3}, {dy:+.3}), L->R ({lr_x:+.3}, {lr_y:+.3}), discs {:.0}x{:.0} / {:.0}x{:.0}",
        pw, ph, pic.x0, pic.y0, green.width(), green.height(), blue.width(), blue.height()
    );
    (p, pic)
}

/// How the picture's box relates to the frame, which says whether that box measures anything.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Extent {
    /// The picture fills the frame, or a box the layout sets (9:16 output, Full Camera, PiP): its
    /// box is that frame or box whatever the picture looks like, so its aspect is not checked.
    Fills,
    /// The picture sits inside the frame with background beside it (a portrait picture in a 16:9
    /// output): its box is the picture's own, and must be 9:16.
    Pillarboxed,
}

/// Upright, and neither squashed nor stretched: the discs are round, and when `Pillarboxed` the
/// picture's own box is 9:16.
fn assert_upright(frame: &Frame, what: &str, extent: Extent) {
    let (p, pic) = pose(frame, what);
    assert_eq!(p, Pose::Upright, "{what}: the card is not upright");
    assert_round_discs(frame, what);
    if extent == Extent::Pillarboxed {
        let aspect = pic.width() / pic.height();
        assert!((aspect - 9.0 / 16.0).abs() < 0.02, "{what}: picture is {}x{} ({aspect:.3}), not 9:16", pic.width(), pic.height());
    }
}

fn assert_round_discs(frame: &Frame, what: &str) {
    for (name, ink_) in [("L", Ink::Green), ("R", Ink::Blue)] {
        let b = frame.blob(ink_, None);
        let ratio = b.width() / b.height();
        assert!((0.95..1.05).contains(&ratio), "{what}: disc {name} is {}x{} — the picture is distorted", b.width(), b.height());
    }
}

const PORTRAIT_OUT: (u32, u32) = (360, 640);
const LANDSCAPE_OUT: (u32, u32) = (640, 360);

/// A camera take's upright 9:16 picture fills a 9:16 output and is pillarboxed in a 16:9 one.
fn extent_of(size: (u32, u32)) -> Extent {
    if size.0 > size.1 {
        Extent::Pillarboxed
    } else {
        Extent::Fills
    }
}

// ---------------------------------------------------------------------------------------------
// Frames of the export walk

/// The checks have teeth: the sideways file with no turn is drawn as stored, TOP to the left.
/// (This is what every sideways camera looked like before the feature.)
#[test]
fn a_sideways_file_with_no_turn_reads_as_turned() {
    let (clips, gpu) = setup!();
    for size in [PORTRAIT_OUT, LANDSCAPE_OUT] {
        let case = Case { what: "sideways_no_turn", camera: clips.path(SIDEWAYS), rotation: 0, layout: Layout::CameraTake, size };
        let frame = case.render(clips, &gpu, 0);
        assert_eq!(pose(&frame, case.what).0, Pose::TopLeft);
    }
}

/// A Pocket-style portrait file, no turn: upright in a 9:16 and in a 16:9 frame.
#[test]
fn a_portrait_camera_take_is_upright_in_both_frames() {
    let (clips, gpu) = setup!();
    let portrait = Case { what: "portrait_take_9x16", camera: clips.path(PORTRAIT), rotation: 0, layout: Layout::CameraTake, size: PORTRAIT_OUT };
    assert_upright(&portrait.render(clips, &gpu, 0), portrait.what, Extent::Fills);
    let landscape = Case { what: "portrait_take_16x9", size: LANDSCAPE_OUT, ..portrait };
    assert_upright(&landscape.render(clips, &gpu, 0), landscape.what, Extent::Pillarboxed);
}

/// A camera on its side (8-bit and Main 10), turned 90 clockwise by the user: upright.
#[test]
fn a_sideways_camera_take_turned_90_is_upright_in_both_frames() {
    let (clips, gpu) = setup!();
    for (file, tag) in [(SIDEWAYS, "8bit"), (SIDEWAYS_10, "main10")] {
        for (size, shape) in [(PORTRAIT_OUT, "9x16"), (LANDSCAPE_OUT, "16x9")] {
            let what = format!("sideways_{tag}_take_turned90_{shape}");
            let case = Case { what: &what, camera: clips.path(file), rotation: 90, layout: Layout::CameraTake, size };
            assert_upright(&case.render(clips, &gpu, 0), &what, extent_of(size));
        }
    }
}

/// A phone clip: its -90 container tag makes it upright with no user turn.
#[test]
fn a_tagged_camera_take_is_upright_with_no_user_turn() {
    let (clips, gpu) = setup!();
    for (size, shape) in [(PORTRAIT_OUT, "9x16"), (LANDSCAPE_OUT, "16x9")] {
        let what = format!("tagged_take_{shape}");
        let case = Case { what: &what, camera: clips.path(TAGGED), rotation: 0, layout: Layout::CameraTake, size };
        assert_upright(&case.render(clips, &gpu, 0), &what, extent_of(size));
    }
}

/// A user turn adds to the tag, clockwise: the tagged clip turned 180 is upside down (TOP at the
/// bottom, L at the right), and turned 270 has TOP to the left.
#[test]
fn a_user_turn_on_a_tagged_clip_adds_to_the_tag() {
    let (clips, gpu) = setup!();
    for (rotation, want) in [(180u16, Pose::UpsideDown), (270, Pose::TopLeft)] {
        for (size, shape) in [(PORTRAIT_OUT, "9x16"), (LANDSCAPE_OUT, "16x9")] {
            let what = format!("tagged_take_plus{rotation}_{shape}");
            let case = Case { what: &what, camera: clips.path(TAGGED), rotation, layout: Layout::CameraTake, size };
            let frame = case.render(clips, &gpu, 0);
            assert_eq!(pose(&frame, &what).0, want, "{what}");
            assert_round_discs(&frame, &what);
        }
    }
}

/// A screen take's camera file, turned by `webcamRotation` (not the screen's), filling the frame
/// and in a picture-in-picture box: sideways turned 90, portrait and tagged with no turn.
#[test]
fn a_camera_file_beside_a_screen_is_upright_full_frame_and_in_pip() {
    let (clips, gpu) = setup!();
    let cameras = [(SIDEWAYS, 90u16, "sideways_turned90"), (SIDEWAYS_10, 90, "sideways_main10_turned90"), (PORTRAIT, 0, "portrait"), (TAGGED, 0, "tagged")];
    for (file, rotation, name) in cameras {
        for (layout, lname) in [(Layout::FullCamera, "full"), (Layout::Pip, "pip")] {
            for (size, shape) in [(PORTRAIT_OUT, "9x16"), (LANDSCAPE_OUT, "16x9")] {
                let what = format!("camera_{name}_{lname}_{shape}");
                let case = Case { what: &what, camera: clips.path(file), rotation, layout, size };
                // Full Camera fills the frame (cover-cropped in 16:9); the PiP box is the
                // layout's, so neither box measures the picture: the discs do.
                assert_upright(&case.render(clips, &gpu, 0), &what, Extent::Fills);
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The MP4 itself

fn ffprobe(args: &[&str], file: &Path) -> String {
    let out = Command::new("ffprobe").args(["-v", "error"]).args(args).arg(file).output().expect("ffprobe");
    assert!(out.status.success(), "ffprobe {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// Frame at `sec` of an MP4 as coded (no autorotate: what any player that ignores tags shows).
fn mp4_frame(file: &Path, sec: f64, w: u32, h: u32) -> Frame {
    let out = Command::new("ffmpeg")
        .args(["-v", "error", "-noautorotate", "-ss", &format!("{sec}"), "-i"])
        .arg(file)
        .args(["-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"])
        .output()
        .expect("ffmpeg");
    assert!(out.status.success(), "ffmpeg frame at {sec}: {}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(out.stdout.len(), (w * h * 4) as usize, "frame at {sec} s: size");
    Frame { w, h, rgba: out.stdout }
}

/// Exports `case`, then checks the file: frame count, duration, coded size, no rotation tag
/// (the pixels themselves are upright), the first frame upright, and (when `uncropped`, the
/// bottom of the card in view) the moving square moved.
fn check_mp4(case: &Case, clips: &Clips, gpu: &Gpu, extent: Extent, uncropped: bool) {
    let dir = std::env::temp_dir().join(format!("openscreen-portrait-mp4-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let out = dir.join(format!("{}.mp4", case.what));
    let stats = case.export_mp4(clips, gpu, &out);
    let (w, h) = case.size;
    assert_eq!(stats.frames, (CLIP_SEC * FPS as f64) as u64, "{}: frames", case.what);
    let dims = ffprobe(&["-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0"], &out);
    assert_eq!(dims, format!("h264,{w},{h}"), "{}: stream", case.what);
    let duration: f64 = ffprobe(&["-show_entries", "format=duration", "-of", "default=nw=1:nk=1"], &out).parse().unwrap();
    assert!((duration - CLIP_SEC).abs() < 0.1, "{}: duration {duration}", case.what);
    let tag = ffprobe(&["-select_streams", "v:0", "-show_entries", "stream_side_data=rotation", "-of", "default=nw=1:nk=1"], &out);
    assert!(tag.is_empty(), "{}: the MP4 carries a rotation tag ({tag})", case.what);
    eprintln!("{}: {} frames, {duration:.3} s, {dims}, no rotation tag — {}", case.what, stats.frames, out.display());

    let first = mp4_frame(&out, 0.0, w, h);
    first.dump(&format!("{}_mp4_first", case.what));
    assert_upright(&first, &format!("{} (MP4, first frame)", case.what), extent);
    let late = mp4_frame(&out, 1.5, w, h);
    late.dump(&format!("{}_mp4_1.5s", case.what));
    assert_upright(&late, &format!("{} (MP4, 1.5 s)", case.what), extent);
    assert_ne!(first.rgba, late.rgba, "{}: the first and a late frame are the same picture", case.what);
    if !uncropped {
        // The bottom of the card, where the square runs, is cropped away in this frame.
        let _ = std::fs::remove_file(&out);
        return;
    }
    // The square slides right along the bottom of the card: later, further right.
    let square = |f: &Frame| {
        let pic = f.picture();
        let rows = (pic.y0 + (pic.height() * 0.79) as u32, pic.y0 + (pic.height() * 0.89) as u32);
        f.blob(Ink::White, Some(rows))
    };
    let (a, b) = (square(&first), square(&late));
    assert!(a.n > 20 && b.n > 20, "{}: square not found ({a:?}, {b:?})", case.what);
    assert!(b.cx > a.cx + 0.2 * first.picture().width(), "{}: the square did not move right ({:.0} -> {:.0})", case.what, a.cx, b.cx);
    let _ = std::fs::remove_file(&out);
}

/// The MP4 export of a portrait camera take in a 9:16 frame: TOP at the top of the encoded file.
#[test]
fn the_mp4_export_of_a_portrait_camera_take_is_upright() {
    let (clips, gpu) = setup!();
    let case = Case { what: "mp4_portrait_take_9x16", camera: clips.path(PORTRAIT), rotation: 0, layout: Layout::CameraTake, size: (540, 960) };
    check_mp4(&case, clips, &gpu, Extent::Fills, true);
    // The same take in a 16:9 MP4: pillarboxed, so the encoded picture's own box must be 9:16.
    let wide = Case { what: "mp4_portrait_take_16x9", size: (960, 540), ..case };
    check_mp4(&wide, clips, &gpu, Extent::Pillarboxed, true);
}

/// The MP4 export with a turned camera: a Main 10 camera take on its side turned 90, and a
/// sideways camera file beside a screen turned by `webcamRotation`, full frame in 16:9.
#[test]
fn the_mp4_export_of_turned_cameras_is_upright() {
    let (clips, gpu) = setup!();
    let take = Case { what: "mp4_sideways_main10_take_turned90_9x16", camera: clips.path(SIDEWAYS_10), rotation: 90, layout: Layout::CameraTake, size: (540, 960) };
    check_mp4(&take, clips, &gpu, Extent::Fills, true);
    let beside = Case { what: "mp4_camera_sideways_turned90_full_16x9", camera: clips.path(SIDEWAYS), rotation: 90, layout: Layout::FullCamera, size: (960, 540) };
    check_mp4(&beside, clips, &gpu, Extent::Fills, false);
    let tagged = Case { what: "mp4_tagged_take_9x16", camera: clips.path(TAGGED), rotation: 0, layout: Layout::CameraTake, size: (540, 960) };
    check_mp4(&tagged, clips, &gpu, Extent::Fills, true);
}

// ---------------------------------------------------------------------------------------------
// The measuring itself, on synthetic frames (no tools, no GPU): it passes the card drawn true and
// fails it squashed or stretched, in both extents.

/// The card (the script's geometry) drawn into `rect` (x, y, w, h) of a magenta `w`x`h` frame,
/// scaled to the rect on each axis: a rect that is not 9:16 is a distorted picture.
fn synthetic_card(w: u32, h: u32, rect: (f64, f64, f64, f64)) -> Frame {
    let (rx, ry, rw, rh) = rect;
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        for x in 0..w {
            let (fx, fy) = (x as f64 + 0.5, y as f64 + 0.5);
            let px: [u8; 3] = if fx < rx || fy < ry || fx >= rx + rw || fy >= ry + rh {
                [255, 0, 255]
            } else {
                let (u, v) = ((fx - rx) / rw * 1080.0, (fy - ry) / rh * 1920.0);
                let disc = |cx: f64| (u - cx).powi(2) + (v - 1100.0).powi(2) <= 120.0f64.powi(2);
                let head = (330.0..600.0).contains(&v) && (u - 540.0).abs() <= (v - 330.0) / 270.0 * 200.0;
                let shaft = (460.0..620.0).contains(&u) && (600.0..900.0).contains(&v);
                if head || shaft {
                    [230, 20, 20]
                } else if disc(170.0) {
                    [20, 200, 20]
                } else if disc(910.0) {
                    [20, 60, 230]
                } else {
                    [96, 96, 96]
                }
            };
            rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
        }
    }
    Frame { w, h, rgba }
}

fn fails(frame: &Frame, extent: Extent) -> bool {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| assert_upright(frame, "synthetic", extent))).is_err()
}

#[test]
fn the_checks_pass_a_true_card_and_fail_a_distorted_one() {
    // Pillarboxed in 640x360: true 9:16 is 202.5 wide.
    let true_box = synthetic_card(640, 360, (218.75, 0.0, 202.5, 360.0));
    assert!(!fails(&true_box, Extent::Pillarboxed), "a true pillarboxed card must pass");
    for (width, what) in [(190.0, "6% narrower"), (180.0, "11% narrower"), (215.0, "6% wider")] {
        let squashed = synthetic_card(640, 360, ((640.0 - width) / 2.0, 0.0, width, 360.0));
        assert!(fails(&squashed, Extent::Pillarboxed), "a pillarboxed card {what} must fail");
    }
    // Filling a frame: the box is the frame, so only the discs can tell. True 9:16 passes; a
    // 9:16 picture stretched to fill a wider frame (a 6% and an 11% stretch) fails.
    assert!(!fails(&synthetic_card(360, 640, (0.0, 0.0, 360.0, 640.0)), Extent::Fills), "a true full-frame card must pass");
    for frame_w in [382u32, 400] {
        let stretched = synthetic_card(frame_w, 640, (0.0, 0.0, frame_w as f64, 640.0));
        assert!(fails(&stretched, Extent::Fills), "a full-frame card stretched to {frame_w}x640 must fail");
    }
    let squeezed = synthetic_card(338, 640, (0.0, 0.0, 338.0, 640.0));
    assert!(fails(&squeezed, Extent::Fills), "a full-frame card squeezed to 338x640 must fail");
}
