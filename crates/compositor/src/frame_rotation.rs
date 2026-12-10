//! Turning a decoded frame upright, once, right after decode.
//!
//! A camera file can be on its side (a camera mounted sideways: the user's `rotation`), and a phone
//! clip carries a display matrix in its container that says how to turn its coded frame. Both are
//! applied here, in the decoder, so that everything downstream (cover maths, zoom, face focus,
//! segmentation, mirror, motion blur) sees an upright frame whose width and height are already
//! swapped for 90 and 270. Unrotated streams pay nothing: no rotator exists for them.
//!
//! Convention: a rotation is clockwise degrees, a multiple of 90, that make the file's picture
//! upright. ffmpeg's display rotation (`av_display_rotation_get`) is counter-clockwise degrees, so
//! a container tag of -90 (what ffmpeg reports for a typical portrait phone clip) is 90 here.

/// Clockwise degrees a stored rotation stands for: 0, 90, 180 or 270. Anything that is not a
/// multiple of 90 is 0 (the scene accepts any `u16`; only quarter turns mean something).
pub fn normalize_turns(turns: u16) -> u16 {
    if turns % 90 == 0 {
        turns % 360
    } else {
        0
    }
}

/// The total clockwise turn of a stream: the container's, then the user's on top of it.
pub fn effective_quarter_turns(container_turns: u16, user_turns: u16) -> u16 {
    (normalize_turns(container_turns) + normalize_turns(user_turns)) % 360
}

/// Clockwise degrees from ffmpeg's display rotation (counter-clockwise degrees, as
/// `av_display_rotation_get` returns them). NaN, or an angle that is not a quarter turn, is 0.
pub fn container_turns_from_display_rotation(ccw_degrees: f64) -> u16 {
    if !ccw_degrees.is_finite() {
        return 0;
    }
    // `av_display_rotation_get` derives the angle with atan2, so a clean quarter turn can come
    // back a hair off: round to the degree before asking for a multiple of 90.
    let clockwise = (-ccw_degrees).round().rem_euclid(360.0) as u16;
    normalize_turns(clockwise)
}

/// The size of a `(w, h)` picture once turned.
pub fn rotated_dims(w: u32, h: u32, turns: u16) -> (u32, u32) {
    match normalize_turns(turns) {
        90 | 270 => (h, w),
        _ => (w, h),
    }
}

/// Where the pixel `(x, y)` of the turned picture comes from in the `(w, h)` source.
pub fn source_of(x: u32, y: u32, w: u32, h: u32, turns: u16) -> (u32, u32) {
    match normalize_turns(turns) {
        90 => (y, h - 1 - x),
        180 => (w - 1 - x, h - 1 - y),
        270 => (w - 1 - y, x),
        _ => (x, y),
    }
}

/// One plane of `w` x `h` samples, `comps` interleaved per sample (1 for luma, 2 for the CbCr
/// plane of a biplanar frame), turned clockwise by `turns`. The reference the GPU rotation is
/// checked against, at any bit depth.
pub fn rotate_plane<T: Copy>(src: &[T], w: u32, h: u32, comps: u32, turns: u16) -> Vec<T> {
    let (dw, dh) = rotated_dims(w, h, turns);
    let mut out = Vec::with_capacity((dw * dh * comps) as usize);
    for y in 0..dh {
        for x in 0..dw {
            let (sx, sy) = source_of(x, y, w, h, turns);
            let at = ((sy * w + sx) * comps) as usize;
            out.extend_from_slice(&src[at..at + comps as usize]);
        }
    }
    out
}

#[cfg(target_os = "macos")]
pub(crate) use mac::{pixel_buffer_of, FrameRotator};
#[cfg(all(test, target_os = "macos"))]
pub(crate) use mac::test_support;

/// The decoder step on macOS: a `VTPixelRotationSession` turns the decoded `CVPixelBuffer` into an
/// upright one of the same pixel format (8-bit `420v`/`420f` or 10-bit `x420`/`xf20`).
///
/// Why VideoToolbox and not a Metal pass: on this machine it moves every sample exactly (checked
/// sample for sample on NV12 and `x420`, 6x4 up to 3840x2160, all three turns; a 4x2 frame, whose
/// chroma plane is a single pair, is the one size it gets wrong), it keeps the format without a
/// shader per bit depth, and it costs about 2 ms a 1080p frame and 4.7 ms a 4K 10-bit frame
/// (Apple M1 Max). It returns once the destination is written, so the frame is complete when the
/// compositor samples it. Requires macOS 13, the app's minimum.
#[cfg(target_os = "macos")]
mod mac {
    use super::{normalize_turns, rotated_dims};
    use crate::ffi::{av_frame_alloc, av_frame_free, AVFrame, AVPixelFormat};
    use crate::mac_frames::{create_pixel_buffer, CVPixelBufferRef};
    use anyhow::{bail, Result};
    use std::ffi::c_void;
    use std::ptr;

    type CFStringRef = *const c_void;

    #[link(name = "VideoToolbox", kind = "framework")]
    extern "C" {
        fn VTPixelRotationSessionCreate(allocator: *const c_void, session_out: *mut *mut c_void) -> i32;
        fn VTPixelRotationSessionRotateImage(
            session: *mut c_void,
            source: *mut c_void,
            destination: *mut c_void,
        ) -> i32;
        fn VTPixelRotationSessionInvalidate(session: *mut c_void);
        fn VTSessionSetProperty(session: *mut c_void, key: CFStringRef, value: *const c_void) -> i32;

        static kVTPixelRotationPropertyKey_Rotation: CFStringRef;
        static kVTRotation_CW90: CFStringRef;
        static kVTRotation_180: CFStringRef;
        static kVTRotation_CCW90: CFStringRef;
    }

    #[link(name = "CoreVideo", kind = "framework")]
    extern "C" {
        fn CVPixelBufferGetWidth(p: *mut c_void) -> usize;
        fn CVPixelBufferGetHeight(p: *mut c_void) -> usize;
        fn CVPixelBufferGetPixelFormatType(p: *mut c_void) -> u32;
        fn CVBufferPropagateAttachments(source: *mut c_void, destination: *mut c_void);
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
    }

    const fn four_cc(code: &[u8; 4]) -> u32 {
        ((code[0] as u32) << 24) | ((code[1] as u32) << 16) | ((code[2] as u32) << 8) | code[3] as u32
    }

    /// The 4:2:0 biplanar formats a quarter turn keeps as they are: the chroma plane is half the
    /// size on both axes, so it turns like the luma. A 4:2:2 or 4:4:4 frame would come out of a
    /// quarter turn as a layout no format names (4:4:0). 4:2:2 10-bit HEVC is a common camera
    /// mode: such a file cannot be turned here (an export says so, the preview shows it as is).
    const QUARTER_TURNABLE: [u32; 4] = [
        four_cc(b"420v"), // 420YpCbCr8BiPlanarVideoRange (NV12)
        four_cc(b"420f"), // 420YpCbCr8BiPlanarFullRange
        four_cc(b"x420"), // 420YpCbCr10BiPlanarVideoRange (P010-like, the HEVC Main 10 camera)
        four_cc(b"xf20"), // 420YpCbCr10BiPlanarFullRange
    ];

    /// Output buffers kept alive in turn. The compositor samples a buffer through a Metal texture
    /// that does not retain it, and the GPU may still read frame N while frame N+1 is turned: each
    /// frame goes to the next buffer of the ring, so a buffer is written again three frames later.
    const RING: usize = 3;

    /// The `CVPixelBufferRef` a decoded frame carries: VideoToolbox puts it in `data[3]`,
    /// `mac_frames::CpuFrames` in `data[0]` under the `AV_PIX_FMT_D3D11` sentinel (the same rule
    /// as `compositor_macos::Compositor::pixel_buffer_of`).
    pub(crate) unsafe fn pixel_buffer_of(frame: *const AVFrame) -> Option<*mut c_void> {
        if frame.is_null() {
            return None;
        }
        let pb = match (*frame).format {
            f if f == AVPixelFormat::AV_PIX_FMT_VIDEOTOOLBOX as i32 => (*frame).data[3],
            f if f == AVPixelFormat::AV_PIX_FMT_D3D11 as i32 => (*frame).data[0],
            _ => return None,
        } as *mut c_void;
        (!pb.is_null()).then_some(pb)
    }

    /// Turns each decoded frame of one stream by a fixed clockwise quarter turn (90, 180 or 270),
    /// and presents the result under the contract `compositor_macos::nv12_srvs` reads: the
    /// `AV_PIX_FMT_D3D11` sentinel, the buffer in `data[0]`, the visible size in
    /// `width`/`height` (swapped for 90 and 270), `pts` carried over.
    pub(crate) struct FrameRotator {
        session: *mut c_void,
        turns: u16,
        ring: Vec<CVPixelBufferRef>,
        /// `(width, height, pixel format)` of the ring's buffers.
        ring_key: (usize, usize, u32),
        next: usize,
        /// The frame handed out. Borrows `data[0]` from the ring; owns no pixels.
        present: *mut AVFrame,
        /// `present` holds the turn of the frame last given to `rotate`. False after a frame that
        /// could not be turned (passed through, see `rotate`).
        has_output: bool,
        warned: bool,
        /// `Some(file)` for an export: a frame that cannot be turned is an error naming the file,
        /// never a sideways frame written into the output. `None` (preview): passed through.
        fail_loudly: Option<String>,
        /// Frames turned so far, for the tests that pin "one turn per frame handed out".
        turned: u64,
    }

    unsafe impl Send for FrameRotator {}

    impl FrameRotator {
        /// A rotator for `turns` clockwise degrees. `None` for no turn at all: an upright stream
        /// has no rotator and keeps the decoder's own frames.
        pub(crate) fn new(turns: u16) -> Result<Option<FrameRotator>> {
            let turns = normalize_turns(turns);
            if turns == 0 {
                return Ok(None);
            }
            unsafe {
                let mut session: *mut c_void = ptr::null_mut();
                let status = VTPixelRotationSessionCreate(ptr::null(), &mut session);
                if status != 0 || session.is_null() {
                    bail!("VTPixelRotationSessionCreate a échoué (OSStatus={status})");
                }
                let value = match turns {
                    90 => kVTRotation_CW90,
                    180 => kVTRotation_180,
                    _ => kVTRotation_CCW90,
                };
                let status = VTSessionSetProperty(session, kVTPixelRotationPropertyKey_Rotation, value);
                if status != 0 {
                    VTPixelRotationSessionInvalidate(session);
                    CFRelease(session);
                    bail!("VTSessionSetProperty(Rotation, {turns}) a échoué (OSStatus={status})");
                }
                let present = av_frame_alloc();
                if present.is_null() {
                    VTPixelRotationSessionInvalidate(session);
                    CFRelease(session);
                    bail!("av_frame_alloc (frame_rotation)");
                }
                Ok(Some(FrameRotator {
                    session,
                    turns,
                    ring: Vec::new(),
                    ring_key: (0, 0, 0),
                    next: 0,
                    present,
                    has_output: false,
                    warned: false,
                    fail_loudly: None,
                    turned: 0,
                }))
            }
        }

        pub(crate) fn turns(&self) -> u16 {
            self.turns
        }

        /// Export mode: a frame of `file` that cannot be turned makes `rotate` fail, naming the
        /// file and the reason, instead of passing the frame through sideways.
        pub(crate) fn fail_loudly(&mut self, file: &str) {
            self.fail_loudly = Some(file.to_string());
        }

        /// How many frames this rotator has turned.
        #[cfg(test)]
        pub(crate) fn turned_count(&self) -> u64 {
            self.turned
        }

        /// The turned frame of the last `rotate`, if it could be turned.
        pub(crate) fn current(&self) -> Option<*mut AVFrame> {
            self.has_output.then_some(self.present)
        }

        /// Turns `src` (a frame the decoder just handed out) and returns the upright frame, valid
        /// until the next call. A frame without a pixel buffer (end of stream) is returned as it
        /// is. A frame that cannot be turned (a quarter turn of a 4:2:2 frame, a session error) is
        /// an error in an export (`fail_loudly`); in the preview it is returned as it is,
        /// sideways, with one line in the log, so the picture stays on screen.
        pub(crate) unsafe fn rotate(&mut self, src: *mut AVFrame) -> Result<*mut AVFrame> {
            self.has_output = false;
            let Some(src_pb) = pixel_buffer_of(src) else {
                return Ok(src);
            };
            let format = CVPixelBufferGetPixelFormatType(src_pb);
            if self.turns != 180 && !QUARTER_TURNABLE.contains(&format) {
                return self.cannot_turn(
                    src,
                    format!(
                        "format CoreVideo {format:#010x} : un quart de tour ne garde que le 4:2:0 (un fichier 4:2:2 ou 4:4:4 ne peut pas être tourné de {}°)",
                        self.turns
                    ),
                );
            }
            // The whole buffer is turned. A buffer larger than the visible frame (odd sizes,
            // rounded up to even by `CpuFrames`) puts its padding row or column on the top or left
            // of the turned picture, where the compositor reads the visible area from the top
            // left: a one-pixel edge line at worst, for a size no camera produces.
            let (bw, bh) = (CVPixelBufferGetWidth(src_pb), CVPixelBufferGetHeight(src_pb));
            let (dw, dh) = rotated_dims(bw as u32, bh as u32, self.turns);
            let key = (dw as usize, dh as usize, format);
            if self.ring_key != key {
                self.ring.clear();
                self.ring_key = key;
                self.next = 0;
            }
            if self.ring.len() < RING {
                self.ring.push(create_pixel_buffer(key.0, key.1, format)?);
                self.next = self.ring.len() - 1;
            }
            let dst = self.ring[self.next].as_ptr();
            self.next = (self.next + 1) % RING;
            let status = VTPixelRotationSessionRotateImage(self.session, src_pb, dst);
            if status != 0 {
                return self.cannot_turn(
                    src,
                    format!("VTPixelRotationSessionRotateImage a échoué (OSStatus={status}, {bw}x{bh} {format:#010x})"),
                );
            }
            // Colour space, range and transfer function travel with the picture.
            CVBufferPropagateAttachments(src_pb, dst);
            let (vw, vh) = rotated_dims((*src).width as u32, (*src).height as u32, self.turns);
            let present = self.present;
            (*present).data[0] = dst as *mut u8;
            (*present).data[1] = ptr::null_mut();
            (*present).data[3] = ptr::null_mut();
            (*present).width = vw as i32;
            (*present).height = vh as i32;
            (*present).format = AVPixelFormat::AV_PIX_FMT_D3D11 as i32;
            (*present).pts = (*src).pts;
            (*present).best_effort_timestamp = (*src).best_effort_timestamp;
            self.has_output = true;
            self.turned += 1;
            Ok(present)
        }

        /// A frame that cannot be turned: an error naming the file in an export (a sideways frame
        /// must not be written into the output), passed through as it is in the preview.
        fn cannot_turn(&mut self, src: *mut AVFrame, reason: String) -> Result<*mut AVFrame> {
            if let Some(file) = &self.fail_loudly {
                bail!("rotation {}° de {file} impossible : {reason}", self.turns);
            }
            self.warn_once(&format!("{reason}, l'image reste telle quelle"));
            Ok(src)
        }

        fn warn_once(&mut self, message: &str) {
            if !self.warned {
                self.warned = true;
                eprintln!("[frame_rotation] rotation {} : {message}", self.turns);
            }
        }
    }

    impl Drop for FrameRotator {
        fn drop(&mut self) {
            unsafe {
                (*self.present).data[0] = ptr::null_mut();
                av_frame_free(&mut self.present);
                VTPixelRotationSessionInvalidate(self.session);
                CFRelease(self.session);
            }
        }
    }

    #[cfg(test)]
    pub(crate) mod test_support {
        //! CPU access to biplanar buffers for the tests: write planes in, read planes back, at
        //! 8 bits (one byte a sample) or 10 bits (16-bit samples, the value in the high bits).
        use super::*;
        use std::path::PathBuf;
        use std::process::Command;
        use std::sync::OnceLock;

        #[link(name = "CoreVideo", kind = "framework")]
        extern "C" {
            fn CVPixelBufferLockBaseAddress(p: *mut c_void, flags: u64) -> i32;
            fn CVPixelBufferUnlockBaseAddress(p: *mut c_void, flags: u64) -> i32;
            fn CVPixelBufferGetBaseAddressOfPlane(p: *mut c_void, plane: usize) -> *mut u8;
            fn CVPixelBufferGetBytesPerRowOfPlane(p: *mut c_void, plane: usize) -> usize;
            fn CVPixelBufferGetWidthOfPlane(p: *mut c_void, plane: usize) -> usize;
            fn CVPixelBufferGetHeightOfPlane(p: *mut c_void, plane: usize) -> usize;
        }

        pub(crate) const NV12: u32 = four_cc(b"420v");
        pub(crate) const X420: u32 = four_cc(b"x420");

        pub(crate) fn is_16_bit(format: u32) -> bool {
            format == X420 || format == four_cc(b"xf20")
        }

        /// Samples of one plane, `(plane width, plane height, comps-interleaved samples)`.
        pub(crate) type Plane = (u32, u32, Vec<u16>);

        /// A buffer of `format` whose sample `i` of plane `p` (row-major, components interleaved)
        /// is `value(p, i)`.
        pub(crate) fn buffer_with(
            w: usize,
            h: usize,
            format: u32,
            value: impl Fn(usize, usize) -> u16,
        ) -> CVPixelBufferRef {
            unsafe {
                let pb = create_pixel_buffer(w, h, format).expect("CVPixelBuffer");
                assert_eq!(CVPixelBufferLockBaseAddress(pb.as_ptr(), 0), 0);
                for plane in 0..2 {
                    let base = CVPixelBufferGetBaseAddressOfPlane(pb.as_ptr(), plane);
                    let pitch = CVPixelBufferGetBytesPerRowOfPlane(pb.as_ptr(), plane);
                    let pw = CVPixelBufferGetWidthOfPlane(pb.as_ptr(), plane);
                    let ph = CVPixelBufferGetHeightOfPlane(pb.as_ptr(), plane);
                    let comps = if plane == 0 { 1 } else { 2 };
                    for y in 0..ph {
                        for i in 0..pw * comps {
                            let v = value(plane, y * pw * comps + i);
                            if is_16_bit(format) {
                                *(base.add(y * pitch) as *mut u16).add(i) = v;
                            } else {
                                *base.add(y * pitch + i) = v as u8;
                            }
                        }
                    }
                }
                CVPixelBufferUnlockBaseAddress(pb.as_ptr(), 0);
                pb
            }
        }

        /// The two planes of `pb`, each as `(width, height, samples)`.
        pub(crate) unsafe fn planes_of(pb: *mut c_void) -> [Plane; 2] {
            let format = CVPixelBufferGetPixelFormatType(pb);
            assert_eq!(CVPixelBufferLockBaseAddress(pb, 1), 0);
            let read = |plane: usize| -> Plane {
                let base = CVPixelBufferGetBaseAddressOfPlane(pb, plane);
                let pitch = CVPixelBufferGetBytesPerRowOfPlane(pb, plane);
                let pw = CVPixelBufferGetWidthOfPlane(pb, plane);
                let ph = CVPixelBufferGetHeightOfPlane(pb, plane);
                let comps = if plane == 0 { 1 } else { 2 };
                let mut out = Vec::with_capacity(pw * ph * comps);
                for y in 0..ph {
                    for i in 0..pw * comps {
                        out.push(if is_16_bit(format) {
                            *(base.add(y * pitch) as *const u16).add(i)
                        } else {
                            *base.add(y * pitch + i) as u16
                        });
                    }
                }
                (pw as u32, ph as u32, out)
            };
            let planes = [read(0), read(1)];
            CVPixelBufferUnlockBaseAddress(pb, 1);
            planes
        }

        pub(crate) unsafe fn format_of(pb: *mut c_void) -> u32 {
            CVPixelBufferGetPixelFormatType(pb)
        }

        /// Test files made by ffmpeg, once per run: a portrait picture (64x128, four distinct
        /// corners) stored sideways, turned a quarter counter-clockwise as a phone or a camera on
        /// its side stores it, with and without a container tag of -90, in H.264 and HEVC Main 10.
        pub(crate) fn ffmpeg() -> Option<PathBuf> {
            ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]
                .iter()
                .map(PathBuf::from)
                .find(|p| p.exists())
        }

        pub(crate) struct Fixtures {
            pub(crate) dir: PathBuf,
        }

        impl Fixtures {
            pub(crate) fn path(&self, name: &str) -> String {
                self.dir.join(name).to_string_lossy().into_owned()
            }
        }

        /// Made once per test run. `None` (the tests then say so and pass) without ffmpeg.
        pub(crate) fn fixtures() -> Option<&'static Fixtures> {
            static FIXTURES: OnceLock<Option<Fixtures>> = OnceLock::new();
            FIXTURES
                .get_or_init(|| {
                    let ff = ffmpeg()?;
                    let dir = std::env::temp_dir().join(format!("openscreen-rotation-{}", std::process::id()));
                    std::fs::create_dir_all(&dir).ok()?;
                    let picture = "color=c=0x808080:s=64x128:d=0.6:r=10";
                    let corners = "drawbox=x=0:y=0:w=16:h=16:color=0xFFFFFF:t=fill,\
                                   drawbox=x=48:y=0:w=16:h=16:color=0x000000:t=fill,\
                                   drawbox=x=0:y=112:w=16:h=16:color=0x404040:t=fill,\
                                   drawbox=x=48:y=112:w=16:h=16:color=0xC0C0C0:t=fill";
                    let run = |args: &[&str]| -> Option<()> {
                        let ok = Command::new(&ff).args(["-v", "error", "-y"]).args(args).status().ok()?.success();
                        ok.then_some(())
                    };
                    let vf8 = format!("{corners},transpose=cclock,format=yuv420p");
                    let vf10 = format!("{corners},transpose=cclock,format=yuv420p10le");
                    let p = |n: &str| dir.join(n).to_string_lossy().into_owned();
                    run(&["-f", "lavfi", "-i", picture, "-vf", &vf8, "-c:v", "libx264", &p("sideways_h264.mp4")])?;
                    run(&["-display_rotation:v:0", "-90", "-i", &p("sideways_h264.mp4"), "-c", "copy", &p("tagged_h264.mp4")])?;
                    run(&[
                        "-f", "lavfi", "-i", picture, "-vf", &vf10, "-c:v", "libx265", "-x265-params", "log-level=error",
                        "-tag:v", "hvc1", &p("sideways_hevc10.mov"),
                    ])?;
                    run(&["-display_rotation:v:0", "-90", "-i", &p("sideways_hevc10.mov"), "-c", "copy", &p("tagged_hevc10.mov")])?;
                    // A picture that changes every frame: a 16x16 white box 8 pixels lower each
                    // frame (top at 8 * (i + 1) in the upright picture), stored sideways.
                    run(&[
                        "-f", "lavfi", "-i", "color=c=0x808080:s=64x128:d=1.2:r=10",
                        "-f", "lavfi", "-i", "color=c=0xFFFFFF:s=16x16:r=10",
                        "-filter_complex", "[0][1]overlay=x=24:y=8*n:shortest=1,transpose=cclock,format=yuv420p",
                        "-c:v", "libx264", &p("moving_sideways_h264.mp4"),
                    ])?;
                    // Its upright twin, for the export walk to be compared against.
                    run(&[
                        "-f", "lavfi", "-i", "color=c=0x808080:s=64x128:d=1.2:r=10",
                        "-f", "lavfi", "-i", "color=c=0xFFFFFF:s=16x16:r=10",
                        "-filter_complex", "[0][1]overlay=x=24:y=8*n:shortest=1,format=yuv420p",
                        "-c:v", "libx264", &p("moving_upright_h264.mp4"),
                    ])?;
                    Some(Fixtures { dir })
                })
                .as_ref()
        }

        /// A decoded-looking frame: VideoToolbox's convention, the buffer in `data[3]`.
        pub(crate) fn videotoolbox_frame(pb: &CVPixelBufferRef, w: i32, h: i32, pts: i64) -> Box<AVFrame> {
            let mut frame: Box<AVFrame> = Box::new(unsafe { std::mem::zeroed() });
            frame.format = AVPixelFormat::AV_PIX_FMT_VIDEOTOOLBOX as i32;
            frame.data[3] = pb.as_ptr() as *mut u8;
            frame.width = w;
            frame.height = h;
            frame.pts = pts;
            frame.best_effort_timestamp = pts;
            frame
        }
    }

    #[cfg(test)]
    mod tests {
        use super::test_support::*;
        use super::*;
        use crate::frame_rotation::rotate_plane;

        /// A distinct value for every sample, at the depth of `format`.
        fn sample_value(format: u32) -> impl Fn(usize, usize) -> u16 {
            move |plane, i| {
                let v = (i * 7 + plane * 101) as u16;
                if is_16_bit(format) {
                    (v % 1024) << 6
                } else {
                    v % 256
                }
            }
        }

        #[test]
        fn no_turn_means_no_rotator() {
            assert!(FrameRotator::new(0).unwrap().is_none());
            assert!(FrameRotator::new(360).unwrap().is_none());
            assert!(FrameRotator::new(45).unwrap().is_none());
        }

        /// The step the decoder runs: each sample of both planes lands where the reference turn
        /// puts it, the format is kept (so 10-bit stays 10-bit), the size is swapped for 90 and
        /// 270, and the frame keeps its time.
        #[test]
        fn nv12_and_10_bit_frames_turn_sample_for_sample_like_the_reference() {
            let (w, h) = (64usize, 32usize);
            for format in [NV12, X420] {
                let src = buffer_with(w, h, format, sample_value(format));
                let src_planes = unsafe { planes_of(src.as_ptr()) };
                for turns in [90u16, 180, 270] {
                    let mut rotator = FrameRotator::new(turns).unwrap().expect("a rotator");
                    let mut frame = videotoolbox_frame(&src, w as i32, h as i32, 4242);
                    let out = unsafe { rotator.rotate(&mut *frame) }.expect("rotate");
                    let (ew, eh) = rotated_dims(w as u32, h as u32, turns);
                    unsafe {
                        assert_eq!((*out).format, AVPixelFormat::AV_PIX_FMT_D3D11 as i32);
                        assert_eq!(((*out).width as u32, (*out).height as u32), (ew, eh), "{turns}");
                        assert_eq!((*out).pts, 4242);
                        assert_eq!((*out).best_effort_timestamp, 4242);
                        let pb = pixel_buffer_of(out).expect("turned buffer");
                        assert_eq!(format_of(pb), format, "the pixel format is kept");
                        let got = planes_of(pb);
                        for (plane, comps) in [(0usize, 1u32), (1, 2)] {
                            let (pw, ph, ref samples) = src_planes[plane];
                            let want = rotate_plane(samples, pw, ph, comps, turns);
                            assert_eq!(
                                (got[plane].0, got[plane].1),
                                rotated_dims(pw, ph, turns),
                                "plane {plane} size, {format:#x} {turns}"
                            );
                            assert!(
                                got[plane].2 == want,
                                "plane {plane} of {format:#x} turned {turns} differs from the reference"
                            );
                        }
                    }
                    assert_eq!(rotator.current(), Some(out));
                }
            }
        }

        /// The GPU may still read the last frame while the next one is turned: consecutive frames
        /// never share a buffer.
        #[test]
        fn consecutive_frames_go_to_different_buffers() {
            let src = buffer_with(64, 32, NV12, sample_value(NV12));
            let mut rotator = FrameRotator::new(90).unwrap().unwrap();
            let mut seen = Vec::new();
            for i in 0..RING {
                let mut frame = videotoolbox_frame(&src, 64, 32, i as i64);
                let out = unsafe { rotator.rotate(&mut *frame) }.unwrap();
                seen.push(unsafe { pixel_buffer_of(out) }.unwrap());
            }
            seen.sort();
            seen.dedup();
            assert_eq!(seen.len(), RING);
        }

        /// A 4:2:2 frame (a common 10-bit HEVC camera mode) has no format a quarter turn can
        /// keep. In an export that is an error naming the file; in the preview the frame passes
        /// through, sideways, so the picture stays on screen.
        #[test]
        fn an_unturnable_frame_fails_the_export_and_passes_through_the_preview() {
            let x422 = four_cc(b"x422");
            let src = buffer_with(64, 32, x422, |_, _| 512 << 6);
            let mut frame = videotoolbox_frame(&src, 64, 32, 7);
            let src_ptr = &mut *frame as *mut AVFrame;

            let mut preview = FrameRotator::new(90).unwrap().unwrap();
            let out = unsafe { preview.rotate(src_ptr) }.expect("the preview passes it through");
            assert_eq!(out, src_ptr);
            assert_eq!(preview.current(), None);

            let mut export = FrameRotator::new(90).unwrap().unwrap();
            export.fail_loudly("/takes/camera-422.mov");
            let err = unsafe { export.rotate(src_ptr) }.expect_err("the export must fail");
            let msg = format!("{err:#}");
            assert!(msg.contains("/takes/camera-422.mov"), "{msg}");
            assert!(msg.contains("4:2:2") || msg.contains("4:2:0"), "{msg}");
        }

        /// A frame with no picture (the end of a stream) goes through untouched, and the rotator
        /// then has no turned frame to offer.
        #[test]
        fn a_frame_without_a_buffer_goes_through() {
            let mut rotator = FrameRotator::new(90).unwrap().unwrap();
            let mut empty: Box<AVFrame> = Box::new(unsafe { std::mem::zeroed() });
            empty.format = -1;
            let out = unsafe { rotator.rotate(&mut *empty) }.unwrap();
            assert_eq!(out, &mut *empty as *mut AVFrame);
            assert_eq!(rotator.current(), None);
        }
    }

    /// The decoder end to end, on real files made by ffmpeg in the test: a portrait picture with
    /// four distinct corners, stored sideways (turned a quarter counter-clockwise, as a phone or a
    /// camera on its side stores it), with and without a container tag of -90.
    #[cfg(test)]
    mod decoder_tests {
        use super::test_support::*;
        use super::*;
        use crate::frame_rotation::rotate_plane;
        use crate::pipeline_macos::Decoder;
        use std::process::Command;

        /// The upright picture: 64x128, corners (top-left, top-right, bottom-left, bottom-right)
        /// in 8-bit video-range luma.
        const UPRIGHT: (u32, u32) = (64, 128);
        const CORNERS: [u16; 4] = [235, 16, 71, 181];

        fn gpu() -> Option<crate::d3d::Gpu> {
            crate::d3d::Gpu::create(false).ok()
        }

        /// `(width, height, [tl, tr, bl, br] luma at 8 bits)` of a frame, read 8 pixels in from
        /// each corner (the middle of each 16-pixel box).
        unsafe fn look(frame: *mut AVFrame) -> (u32, u32, [u16; 4]) {
            let pb = pixel_buffer_of(frame).expect("a frame with a picture");
            let format = format_of(pb);
            let [(pw, _, luma), _] = planes_of(pb);
            let (w, h) = ((*frame).width as u32, (*frame).height as u32);
            let at = |x: u32, y: u32| {
                let v = luma[(y * pw + x) as usize];
                if is_16_bit(format) { v >> 8 } else { v }
            };
            (w, h, [at(8, 8), at(w - 9, 8), at(8, h - 9), at(w - 9, h - 9)])
        }

        fn assert_corners(got: [u16; 4], want: [u16; 4], what: &str) {
            for (g, w) in got.iter().zip(want) {
                assert!(g.abs_diff(w) <= 12, "{what}: corners {got:?}, expected about {want:?}");
            }
        }

        fn opened(path: &str, gpu: &crate::d3d::Gpu, export: bool) -> Decoder {
            if export {
                Decoder::open_for_export(path, gpu).expect("open_for_export")
            } else {
                Decoder::open(path, gpu).expect("open")
            }
        }

        /// A phone clip: the container says -90, nothing else does. Upright and unsquashed through
        /// both openings (preview takes VideoToolbox, export the software decoder for 8-bit H.264).
        #[test]
        fn a_clip_tagged_minus_90_comes_out_upright_for_preview_and_export() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            for export in [false, true] {
                let mut dec = opened(&fx.path("tagged_h264.mp4"), &gpu, export);
                assert_eq!(dec.container_rotation_turns(), 90);
                assert_eq!(dec.rotation_turns(), 90);
                let (w, h, corners) = unsafe { look(dec.next().unwrap()) };
                assert_eq!((w, h), UPRIGHT, "export={export}");
                assert_corners(corners, CORNERS, &format!("tagged, export={export}"));
            }
        }

        /// The ffmpeg command line turns the same file the same way: the convention is ffmpeg's.
        #[test]
        fn the_turn_matches_what_ffmpeg_itself_shows() {
            let (Some(fx), Some(ff)) = (fixtures(), ffmpeg()) else {
                eprintln!("pas de ffmpeg — test sauté");
                return;
            };
            let out = Command::new(ff)
                .args(["-v", "error", "-i", &fx.path("tagged_h264.mp4"), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"])
                .output()
                .expect("ffmpeg");
            let (w, h) = UPRIGHT;
            assert_eq!(out.stdout.len(), (w * h) as usize, "ffmpeg shows it {w}x{h}");
            let at = |x: u32, y: u32| out.stdout[(y * w + x) as usize];
            // Full-range grey from ffmpeg: white, black, dark, light, as in `CORNERS`.
            assert!(at(8, 8) > 240 && at(w - 9, 8) < 15, "top: {} {}", at(8, 8), at(w - 9, 8));
            assert!(at(8, h - 9) < at(w - 9, h - 9), "bottom: {} {}", at(8, h - 9), at(w - 9, h - 9));
        }

        /// A camera on its side: no tag, the user's 90. Set before the first frame, or after one
        /// is held, where the held frame turns at once (a paused preview).
        #[test]
        fn a_user_turn_makes_a_sideways_file_upright_and_turns_the_held_frame() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let path = fx.path("sideways_h264.mp4");
            let mut dec = opened(&path, &gpu, false);
            assert_eq!(dec.container_rotation_turns(), 0);
            dec.set_user_rotation(90).unwrap();
            let (w, h, corners) = unsafe { look(dec.next().unwrap()) };
            assert_eq!((w, h), UPRIGHT);
            assert_corners(corners, CORNERS, "user 90 before decode");

            let mut dec = opened(&path, &gpu, true);
            let (w, h, _) = unsafe { look(dec.next().unwrap()) };
            assert_eq!((w, h), (UPRIGHT.1, UPRIGHT.0), "sideways as stored");
            dec.set_user_rotation(90).unwrap();
            let (w, h, corners) = unsafe { look(dec.cur_frame()) };
            assert_eq!((w, h), UPRIGHT);
            assert_corners(corners, CORNERS, "user 90 on the held frame");
            // Back to none: the decoder's own frame again, sideways.
            dec.set_user_rotation(0).unwrap();
            assert_eq!(dec.rotation_turns(), 0);
            let (w, h, _) = unsafe { look(dec.cur_frame()) };
            assert_eq!((w, h), (UPRIGHT.1, UPRIGHT.0));
        }

        /// The user's turn adds to the tag: 90 more is upside-down-sideways, 270 more is none.
        #[test]
        fn the_user_turn_adds_to_the_container_tag() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let mut dec = opened(&fx.path("tagged_h264.mp4"), &gpu, false);
            dec.set_user_rotation(90).unwrap();
            assert_eq!(dec.rotation_turns(), 180);
            let (w, h, corners) = unsafe { look(dec.next().unwrap()) };
            assert_eq!((w, h), (UPRIGHT.1, UPRIGHT.0));
            let [a, b, c, d] = CORNERS;
            assert_corners(corners, [c, a, d, b], "tag 90 + user 90");
            dec.set_user_rotation(270).unwrap();
            assert_eq!(dec.rotation_turns(), 0);
            // Not a multiple of 90: ignored, the tag alone.
            dec.set_user_rotation(45).unwrap();
            assert_eq!(dec.rotation_turns(), 90);
        }

        /// Every way out of the decoder is turned: a seek, and a frame promoted from the lookahead.
        #[test]
        fn seeks_and_promoted_lookahead_frames_are_turned_too() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let mut dec = opened(&fx.path("tagged_h264.mp4"), &gpu, false);
            let f = unsafe { dec.seek_to(0.3) }.unwrap();
            assert_eq!(unsafe { look(f) }.0, UPRIGHT.0, "seek_to");
            assert_eq!(unsafe { look(dec.cur_frame()) }.0, UPRIGHT.0, "cur_frame after seek");
            unsafe { dec.peek_next_time_sec() }.unwrap();
            let f = unsafe { dec.commit_peek() }.unwrap();
            let (w, h, corners) = unsafe { look(f) };
            assert_eq!((w, h), UPRIGHT, "commit_peek");
            assert_corners(corners, CORNERS, "commit_peek");
        }

        /// The camera's own files: HEVC Main 10, decoded by VideoToolbox as a 10-bit buffer, stay
        /// 10-bit and come out upright.
        #[test]
        fn a_10_bit_hevc_file_comes_out_upright_and_10_bit() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            for (name, user) in [("tagged_hevc10.mov", 0), ("sideways_hevc10.mov", 90)] {
                let mut dec = opened(&fx.path(name), &gpu, false);
                assert!(dec.uses_videotoolbox(), "{name}: HEVC 10 bits goes through VideoToolbox");
                dec.set_user_rotation(user).unwrap();
                let f = unsafe { dec.next() }.unwrap();
                let pb = unsafe { pixel_buffer_of(f) }.unwrap();
                assert!(is_16_bit(unsafe { format_of(pb) }), "{name}: still 10-bit");
                let (w, h, corners) = unsafe { look(f) };
                assert_eq!((w, h), UPRIGHT, "{name}");
                assert_corners(corners, CORNERS, name);
            }
        }

        /// An upright file has no rotator: the decoder hands out VideoToolbox's frame itself.
        #[test]
        fn an_upright_file_keeps_the_decoders_own_frame() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let mut dec = opened(&fx.path("sideways_h264.mp4"), &gpu, false);
            let f = unsafe { dec.next() }.unwrap();
            assert_eq!(unsafe { (*f).format }, AVPixelFormat::AV_PIX_FMT_VIDEOTOOLBOX as i32);
            assert_eq!(f, unsafe { dec.cur_frame() });
        }

        /// Every frame is its own turn, past the point where the ring of output buffers wraps:
        /// a stale or reordered buffer would show an earlier box position.
        #[test]
        fn each_frame_of_a_moving_picture_is_turned_from_that_frame() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let path = fx.path("moving_sideways_h264.mp4");
            let mut raw = opened(&path, &gpu, false);
            let mut turned = opened(&path, &gpu, false);
            turned.set_user_rotation(90).unwrap();
            let mut previous: Option<Vec<u16>> = None;
            for i in 0..8 {
                let (r, t) = unsafe { (raw.next().unwrap(), turned.next().unwrap()) };
                let [(rw, rh, ry), (cw, ch, ruv)] = unsafe { planes_of(pixel_buffer_of(r).unwrap()) };
                let [(_, _, ty), (_, _, tuv)] = unsafe { planes_of(pixel_buffer_of(t).unwrap()) };
                assert!(ty == rotate_plane(&ry, rw, rh, 1, 90), "frame {i}: luma is not this frame turned");
                assert!(tuv == rotate_plane(&ruv, cw, ch, 2, 90), "frame {i}: chroma is not this frame turned");
                assert!(previous.as_ref() != Some(&ty), "frame {i}: the picture should have moved");
                previous = Some(ty);
            }
        }

        /// A seek decodes from the keyframe up to its target, and only the frame it lands on is
        /// handed out: one turn, not one per frame decoded on the way. The frame is the right one.
        #[test]
        fn a_seek_turns_only_the_frame_it_lands_on() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let path = fx.path("moving_sideways_h264.mp4");
            for export in [false, true] {
                let mut raw = opened(&path, &gpu, export);
                let mut turned = opened(&path, &gpu, export);
                turned.set_user_rotation(90).unwrap();
                assert_eq!(turned.turned_count(), 0);
                // The only keyframe is frame 0: this seek decodes 9 frames.
                let (r, t) = unsafe { (raw.seek_to(0.85).unwrap(), turned.seek_to(0.85).unwrap()) };
                assert_eq!(turned.turned_count(), 1, "export={export}: frames turned during one seek");
                let [(rw, rh, ry), _] = unsafe { planes_of(pixel_buffer_of(r).unwrap()) };
                let [(_, _, ty), _] = unsafe { planes_of(pixel_buffer_of(t).unwrap()) };
                assert!(ty == rotate_plane(&ry, rw, rh, 1, 90), "export={export}: not the frame the seek landed on");
                assert_eq!(unsafe { turned.cur_frame() }, t);
            }
        }

        /// The export walk advances a decoder over several frames at once (speed regions,
        /// catch-up): only the frame it stops on is turned, and it is that frame.
        #[test]
        fn advancing_over_several_frames_turns_only_the_last() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let path = fx.path("moving_sideways_h264.mp4");
            let mut raw = opened(&path, &gpu, true);
            let mut turned = opened(&path, &gpu, true);
            turned.set_user_rotation(90).unwrap();
            unsafe {
                raw.next().unwrap();
                turned.next().unwrap();
                assert_eq!(turned.turned_count(), 1);
                assert!(crate::timeline_walk::advance_decoder_to(&mut raw, 0.65, 0.0).unwrap());
                assert!(crate::timeline_walk::advance_decoder_to(&mut turned, 0.65, 0.0).unwrap());
                assert_eq!(turned.turned_count(), 2, "frames turned while advancing six");
                let [(rw, rh, ry), _] = planes_of(pixel_buffer_of(raw.cur_frame()).unwrap());
                let [(_, _, ty), _] = planes_of(pixel_buffer_of(turned.cur_frame()).unwrap());
                assert!(ty == rotate_plane(&ry, rw, rh, 1, 90), "not the frame the walk stopped on");
            }
        }

        /// The export walk (`timeline_walk::render_frames`, what getFrames and the MP4 compose):
        /// a screen-path clip, drawn alone in a portrait output with no padding, so the upright
        /// picture fills it edge to edge. Returns `(width, height, rgba)` of output frame 0.
        fn render_first_frame(path: &str, screen_rotation: u16, gpu: &crate::d3d::Gpu) -> (u32, u32, Vec<u8>) {
            render_first_frame_with(path, "", screen_rotation, 0, false, gpu)
        }

        /// `render_first_frame` with a camera file too: the camera then fills the frame (a Full
        /// Camera span over the whole clip), so its picture is what the corners show.
        fn render_first_frame_with(
            path: &str,
            webcam: &str,
            screen_rotation: u16,
            webcam_rotation: u16,
            mirror: bool,
            gpu: &crate::d3d::Gpu,
        ) -> (u32, u32, Vec<u8>) {
            use crate::compositor::{live_params_from_scene, Compositor};
            use crate::pipeline::ClipSource;
            let (preset, full_camera) = if webcam.is_empty() {
                ("no-webcam", "")
            } else {
                (
                    "picture-in-picture",
                    r#""cameraFullscreenRegions":[{"clipIndex":0,"startSec":0,"endSec":0.5,"continuesBefore":true,"continuesAfter":true}],"#,
                )
            };
            let json = format!(
                r##"{{"clips":[{{"screenPath":"{path}","webcamPath":"{webcam}","sourceStartSec":0,"sourceEndSec":0.5,"webcamOffsetSec":0,"hasAudio":false,"screenRotation":{screen_rotation},"webcamRotation":{webcam_rotation}}}],
                {full_camera}
                "layout":{{"preset":"{preset}","webcamSize":1,"webcamShape":"rectangle","webcamMirror":{mirror},"webcamPosition":null,"webcamReactiveZoom":false}},
                "effects":{{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0}},
                "background":{{"kind":"color","color":"#ff00ff"}},
                "zoomRegions":[],
                "cursor":{{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"}},
                "cropByClip":[null],
                "output":{{"width":320,"height":640,"fps":10}}}}"##
            );
            let scene = crate::scene::Scene::from_json(&json).expect("scene");
            let comp = Compositor::new_sized(gpu, 320, 640).expect("compositor");
            comp.set_live_params(live_params_from_scene(&scene));
            comp.set_scene(Some(scene));
            let mut cfg = crate::config::Cfg::c8();
            cfg.zoom = false;
            cfg.layout_anim = false;
            cfg.mblur_n = 1;
            cfg.bg_blur = 0.0;
            cfg.cursor = false;
            let clips = [ClipSource {
                screen: path.to_string(),
                webcam: webcam.to_string(),
                source_start_sec: 0.0,
                source_end_sec: 0.5,
                webcam_offset_sec: 0.0,
                has_audio: false,
            }];
            let mut frames =
                unsafe { crate::timeline_walk::render_frames(&clips, gpu, &comp, &cfg, 10, &[0]) }.expect("render_frames");
            let f = frames.remove(0);
            (f.width, f.height, f.rgba)
        }

        /// Upright and unsquashed in the exported frame: each corner box where it belongs, and a
        /// box as wide as it is tall (a squashed sideways frame stretches each box 4x taller).
        fn assert_rendered_upright(w: u32, h: u32, rgba: &[u8], what: &str) {
            assert_rendered_corners(w, h, rgba, [255, 0, 64, 192], what);
        }

        /// The corner boxes of a rendered frame, `[tl, tr, bl, br]` in 8-bit grey, and the box
        /// extent check of `assert_rendered_upright`.
        fn assert_rendered_corners(w: u32, h: u32, rgba: &[u8], want: [i32; 4], what: &str) {
            // The background is magenta: a pixel of the picture is grey, R = G = B.
            let grey = |x: u32, y: u32| {
                let i = ((y * w + x) * 4) as usize;
                let (r, g, b) = (rgba[i] as i32, rgba[i + 1] as i32, rgba[i + 2] as i32);
                if (r - g).abs() > 24 || (g - b).abs() > 24 {
                    -1000 // not the picture
                } else {
                    g
                }
            };
            // Boxes are a quarter of the width and an eighth of the height: sample their middles.
            let (bx, by) = (w / 8, h / 16);
            let corners = [grey(bx, by), grey(w - 1 - bx, by), grey(bx, h - 1 - by), grey(w - 1 - bx, h - 1 - by)];
            for (g, e) in corners.iter().zip(want) {
                assert!((g - e).abs() <= 24, "{what}: corners {corners:?}, expected about {want:?}");
            }
            // Just past the top-left box, right and below: the grey picture, not the box. A box
            // is 16 pixels of a 64x128 picture in each corner, so this holds in every corner.
            let (right, below) = (grey(w / 4 + w / 16, by), grey(bx, h / 8 + h / 32));
            assert!((right - 128).abs() <= 24 && (below - 128).abs() <= 24, "{what}: box extent ({right}, {below})");
        }

        #[test]
        fn the_export_walk_draws_a_tagged_clip_upright_and_unsquashed() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let (w, h, rgba) = render_first_frame(&fx.path("tagged_h264.mp4"), 0, &gpu);
            assert_eq!((w, h), (320, 640));
            assert_rendered_upright(w, h, &rgba, "tag -90, no user turn");
        }

        /// The scene's `screenRotation` reaches the export decoder (a camera-only take goes
        /// through the screen path).
        #[test]
        fn the_export_walk_applies_the_scene_screen_rotation() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let (w, h, rgba) = render_first_frame(&fx.path("sideways_h264.mp4"), 90, &gpu);
            assert_rendered_upright(w, h, &rgba, "sideways file, screenRotation 90");
            let (w, h, rgba) = render_first_frame(&fx.path("sideways_hevc10.mov"), 90, &gpu);
            assert_rendered_upright(w, h, &rgba, "sideways HEVC Main 10, screenRotation 90");
        }

        /// Several output frames of the export walk, each the frame the walk shows at that time,
        /// turned: frame for frame, the box of the sideways file turned 90 sits where the box of
        /// its upright twin does (which source frame the walk holds at each output time is the
        /// walk's business; both files share it).
        #[test]
        fn the_export_walk_turns_every_frame_not_only_the_first() {
            use crate::compositor::{live_params_from_scene, Compositor};
            use crate::pipeline::ClipSource;
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let box_rows = |name: &str, rotation: u16| -> Vec<(u64, Vec<u32>)> {
                let path = fx.path(name);
                let json = format!(
                    r##"{{"clips":[{{"screenPath":"{path}","webcamPath":"","sourceStartSec":0,"sourceEndSec":1.2,"webcamOffsetSec":0,"hasAudio":false,"screenRotation":{rotation}}}],
                    "layout":{{"preset":"no-webcam","webcamSize":1,"webcamShape":"rectangle","webcamMirror":false,"webcamPosition":null,"webcamReactiveZoom":false}},
                    "effects":{{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0}},
                    "background":{{"kind":"color","color":"#ff00ff"}},"zoomRegions":[],
                    "cursor":{{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"}},
                    "cropByClip":[null],"output":{{"width":320,"height":640,"fps":10}}}}"##
                );
                let scene = crate::scene::Scene::from_json(&json).expect("scene");
                let comp = Compositor::new_sized(&gpu, 320, 640).expect("compositor");
                comp.set_live_params(live_params_from_scene(&scene));
                comp.set_scene(Some(scene));
                let mut cfg = crate::config::Cfg::c8();
                cfg.zoom = false;
                cfg.layout_anim = false;
                cfg.mblur_n = 1;
                cfg.bg_blur = 0.0;
                cfg.cursor = false;
                let clips = [ClipSource {
                    screen: path.clone(),
                    webcam: String::new(),
                    source_start_sec: 0.0,
                    source_end_sec: 1.2,
                    webcam_offset_sec: 0.0,
                    has_audio: false,
                }];
                let wanted: Vec<u64> = (0..8).collect();
                let frames = unsafe { crate::timeline_walk::render_frames(&clips, &gpu, &comp, &cfg, 10, &wanted) }
                    .expect("render_frames");
                frames
                    .iter()
                    .map(|f| {
                        let g = |y: u32| f.rgba[((y * f.width + 160) * 4 + 1) as usize];
                        (f.index, (0..f.height).filter(|&y| g(y) > 200).collect())
                    })
                    .collect()
            };
            let turned = box_rows("moving_sideways_h264.mp4", 90);
            let upright = box_rows("moving_upright_h264.mp4", 0);
            assert_eq!(turned.len(), 8);
            let distinct: std::collections::HashSet<_> = upright.iter().map(|(_, rows)| rows.first()).collect();
            assert!(distinct.len() >= 6, "the reference box should move: {upright:?}");
            for ((i, t), (_, u)) in turned.iter().zip(&upright) {
                assert!(!t.is_empty(), "frame {i}: no box");
                assert_eq!((t.first(), t.last()), (u.first(), u.last()), "frame {i}: box rows differ from the upright file's");
            }
        }

        /// A screen take's separate camera file turns by the scene's `webcamRotation`, not by
        /// `screenRotation`.
        #[test]
        fn the_export_walk_applies_the_scene_webcam_rotation_to_the_camera_file() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let screen = fx.path("sideways_h264.mp4");
            let camera = fx.path("sideways_hevc10.mov");
            let (w, h, rgba) = render_first_frame_with(&screen, &camera, 0, 90, false, &gpu);
            assert_rendered_upright(w, h, &rgba, "camera file, webcamRotation 90");
        }

        /// Two clips on the same file share one decoder in the walk. A clip with no entry in the
        /// scene's clip list is not turned: it must not keep the previous clip's turn.
        #[test]
        fn a_clip_missing_from_the_scene_does_not_inherit_the_previous_turn() {
            use crate::compositor::{live_params_from_scene, Compositor};
            use crate::pipeline::ClipSource;
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            let path = fx.path("sideways_h264.mp4");
            let json = format!(
                r##"{{"clips":[{{"screenPath":"{path}","webcamPath":"","sourceStartSec":0,"sourceEndSec":0.5,"webcamOffsetSec":0,"hasAudio":false,"screenRotation":90}}],
                "layout":{{"preset":"no-webcam","webcamSize":1,"webcamShape":"rectangle","webcamMirror":false,"webcamPosition":null,"webcamReactiveZoom":false}},
                "effects":{{"padding":0,"blur":false,"shadow":0,"roundnessFrac":0,"motionBlur":0}},
                "background":{{"kind":"color","color":"#ff00ff"}},"zoomRegions":[],
                "cursor":{{"show":false,"size":1,"smoothing":0,"motionBlur":0,"clickBounce":0,"clipToBounds":false,"theme":"default"}},
                "cropByClip":[null,null],"output":{{"width":320,"height":640,"fps":10}}}}"##
            );
            let scene = crate::scene::Scene::from_json(&json).expect("scene");
            let comp = Compositor::new_sized(&gpu, 320, 640).expect("compositor");
            comp.set_live_params(live_params_from_scene(&scene));
            comp.set_scene(Some(scene));
            let mut cfg = crate::config::Cfg::c8();
            cfg.zoom = false;
            cfg.layout_anim = false;
            cfg.mblur_n = 1;
            cfg.bg_blur = 0.0;
            cfg.cursor = false;
            let clip = || ClipSource {
                screen: path.clone(),
                webcam: String::new(),
                source_start_sec: 0.0,
                source_end_sec: 0.5,
                webcam_offset_sec: 0.0,
                has_audio: false,
            };
            let frames = unsafe { crate::timeline_walk::render_frames(&[clip(), clip()], &gpu, &comp, &cfg, 10, &[0, 7]) }
                .expect("render_frames");
            assert_eq!(frames.len(), 2);
            let first = &frames[0];
            assert_rendered_upright(first.width, first.height, &first.rgba, "clip 0, screenRotation 90");
            // Clip 1: the file as stored, a landscape picture letterboxed in the portrait output,
            // so the top-left of the frame is background, not picture.
            let second = &frames[1];
            let px = &second.rgba[0..3];
            assert!(px[0] > 200 && px[1] < 60 && px[2] > 200, "clip 1 is drawn turned: top-left {px:?}");
        }

        /// Mirror is downstream of the turn: a mirrored camera turned 90 shows the upright picture
        /// flipped left to right (rotate, then mirror). The other order (mirror the file, then
        /// turn) would flip it top to bottom instead, which four distinct corners tell apart.
        #[test]
        fn a_mirrored_turned_camera_is_turned_first_then_mirrored() {
            let (Some(fx), Some(gpu)) = (fixtures(), gpu()) else {
                eprintln!("pas de ffmpeg ou de device Metal — test sauté");
                return;
            };
            // A camera on the screen's own path is no camera at all (`webcam_is_real`).
            let screen = fx.path("sideways_hevc10.mov");
            let camera = fx.path("sideways_h264.mp4");
            let [tl, tr, bl, br] = [255, 0, 64, 192];
            let (w, h, rgba) = render_first_frame_with(&screen, &camera, 0, 90, true, &gpu);
            assert_rendered_corners(w, h, &rgba, [tr, tl, br, bl], "webcamRotation 90 + mirror");
            // The upright picture's own mirror, for comparison: a camera with no turn at all,
            // made upright by its container tag instead, mirrors the same way.
            let tagged = fx.path("tagged_h264.mp4");
            let (w2, h2, rgba2) = render_first_frame_with(&screen, &tagged, 0, 0, true, &gpu);
            assert_eq!((w, h), (w2, h2));
            assert_rendered_corners(w2, h2, &rgba2, [tr, tl, br, bl], "tagged + mirror");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quarter_turns_add_up_modulo_a_full_turn() {
        assert_eq!(effective_quarter_turns(90, 90), 180);
        assert_eq!(effective_quarter_turns(270, 180), 90);
        assert_eq!(effective_quarter_turns(0, 0), 0);
        assert_eq!(effective_quarter_turns(270, 90), 0);
        assert_eq!(effective_quarter_turns(0, 270), 270);
    }

    #[test]
    fn a_rotation_that_is_not_a_quarter_turn_counts_as_none() {
        assert_eq!(normalize_turns(45), 0);
        assert_eq!(normalize_turns(91), 0);
        assert_eq!(normalize_turns(360), 0);
        assert_eq!(normalize_turns(450), 90);
        assert_eq!(effective_quarter_turns(90, 45), 90);
        assert_eq!(effective_quarter_turns(17, 180), 180);
    }

    /// The sign convention, pinned: ffmpeg reports a portrait phone clip as -90 (counter-clockwise
    /// degrees), and that is a 90 degree clockwise turn to make it upright.
    #[test]
    fn the_container_tag_is_counter_clockwise_and_becomes_clockwise_turns() {
        assert_eq!(container_turns_from_display_rotation(-90.0), 90);
        assert_eq!(container_turns_from_display_rotation(90.0), 270);
        assert_eq!(container_turns_from_display_rotation(180.0), 180);
        assert_eq!(container_turns_from_display_rotation(-180.0), 180);
        assert_eq!(container_turns_from_display_rotation(0.0), 0);
        assert_eq!(container_turns_from_display_rotation(-0.0), 0);
        // av_display_rotation_get computes the angle with atan2: allow its rounding noise.
        assert_eq!(container_turns_from_display_rotation(-90.000_000_1), 90);
        assert_eq!(container_turns_from_display_rotation(f64::NAN), 0);
        assert_eq!(container_turns_from_display_rotation(30.0), 0);
    }

    #[test]
    fn a_quarter_turn_swaps_the_sides() {
        assert_eq!(rotated_dims(4, 2, 0), (4, 2));
        assert_eq!(rotated_dims(4, 2, 90), (2, 4));
        assert_eq!(rotated_dims(4, 2, 180), (4, 2));
        assert_eq!(rotated_dims(4, 2, 270), (2, 4));
    }

    /// A 4x2 picture with four distinct corners: a, b on top, c, d at the bottom.
    ///
    /// ```text
    ///   a . . b        90 cw:  c a      180:  d . . c     270 cw:  b d
    ///   c . . d                . .            b . . a              . .
    ///                          . .                                 . .
    ///                          d b                                 a c
    /// ```
    fn corners_after<T: Copy + PartialEq + std::fmt::Debug>(
        out: &[T],
        w: u32,
        h: u32,
        comps: u32,
    ) -> [T; 4] {
        let at = |x: u32, y: u32| out[((y * w + x) * comps) as usize];
        [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)]
    }

    fn luma_4x2<T: Copy>(a: T, b: T, c: T, d: T, fill: T) -> Vec<T> {
        vec![a, fill, fill, b, c, fill, fill, d]
    }

    #[test]
    fn an_8_bit_luma_plane_turns_each_corner_to_the_expected_place() {
        let src = luma_4x2(10u8, 20, 30, 40, 0);
        let (a, b, c, d) = (10, 20, 30, 40);
        let r90 = rotate_plane(&src, 4, 2, 1, 90);
        assert_eq!(corners_after(&r90, 2, 4, 1), [c, a, d, b]);
        let r180 = rotate_plane(&src, 4, 2, 1, 180);
        assert_eq!(corners_after(&r180, 4, 2, 1), [d, c, b, a]);
        let r270 = rotate_plane(&src, 4, 2, 1, 270);
        assert_eq!(corners_after(&r270, 2, 4, 1), [b, d, a, c]);
        assert_eq!(rotate_plane(&src, 4, 2, 1, 0), src);
    }

    /// The 10-bit case (P010 / `x420`): 16-bit samples, the value in the high bits.
    #[test]
    fn a_10_bit_luma_plane_turns_like_the_8_bit_one() {
        let s = |v: u16| v << 6;
        let src = luma_4x2(s(100), s(200), s(300), s(400), 0u16);
        let r90 = rotate_plane(&src, 4, 2, 1, 90);
        assert_eq!(corners_after(&r90, 2, 4, 1), [s(300), s(100), s(400), s(200)]);
        let r270 = rotate_plane(&src, 4, 2, 1, 270);
        assert_eq!(corners_after(&r270, 2, 4, 1), [s(200), s(400), s(100), s(300)]);
    }

    /// The CbCr plane of a 4x2 4:2:0 frame is 2x1 samples of two interleaved components, and a
    /// pair must travel together (Cb then Cr), at both depths.
    #[test]
    fn the_chroma_plane_moves_cb_and_cr_as_one_sample() {
        let nv12_uv: Vec<u8> = vec![1, 2, 3, 4]; // (Cb, Cr) at x=0, then at x=1
        assert_eq!(rotate_plane(&nv12_uv, 2, 1, 2, 90), vec![1, 2, 3, 4]); // 1x2: left on top
        assert_eq!(rotate_plane(&nv12_uv, 2, 1, 2, 180), vec![3, 4, 1, 2]);
        assert_eq!(rotate_plane(&nv12_uv, 2, 1, 2, 270), vec![3, 4, 1, 2]); // 1x2: right on top
        let p010_uv: Vec<u16> = nv12_uv.iter().map(|&v| (v as u16) << 6).collect();
        assert_eq!(
            rotate_plane(&p010_uv, 2, 1, 2, 270),
            vec![3 << 6, 4 << 6, 1 << 6, 2 << 6]
        );
    }

    #[test]
    fn source_of_inverts_each_turn() {
        // 90 cw: the top-left of the turned picture is the source's bottom-left.
        assert_eq!(source_of(0, 0, 4, 2, 90), (0, 1));
        assert_eq!(source_of(1, 0, 4, 2, 90), (0, 0));
        assert_eq!(source_of(0, 3, 4, 2, 90), (3, 1));
        assert_eq!(source_of(0, 0, 4, 2, 180), (3, 1));
        assert_eq!(source_of(0, 0, 4, 2, 270), (3, 0));
        assert_eq!(source_of(2, 1, 4, 2, 0), (2, 1));
    }
}
