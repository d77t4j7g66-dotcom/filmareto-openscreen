import XCTest

import OpenScreenCaptureCore

final class CameraFormatChoiceTests: XCTestCase {
	private func format(_ width: Int, _ height: Int, fps: [ClosedRange<Double>], yuv: Bool = true) -> CameraFormatCandidate {
		CameraFormatCandidate(width: width, height: height, frameRateRanges: fps, isYCbCr420: yuv)
	}

	func testTheLargestThirtyFramesASecondFormatUnderTheCeilingWins() {
		let formats = [
			format(1280, 720, fps: [5...60]),
			format(1920, 1080, fps: [5...30]),
			format(3840, 2160, fps: [5...24]),
			format(2560, 1440, fps: [5...30]),
		]
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 3840, maxHeight: 2160), 3)
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 1920, maxHeight: 1080), 1)
	}

	// A camera held upright (a gimbal such as the DJI Pocket 4P) delivers 1080x1920. The app's
	// ceiling is always a landscape box, and a portrait format is judged like its landscape twin:
	// long side against long side, short side against short side.
	func testAPortraitFormatFitsTheCeilingOfItsLandscapeTwin() {
		let formats = [
			format(720, 1280, fps: [5...30]),
			format(1080, 1920, fps: [5...30]),
		]
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 1920, maxHeight: 1080), 1)
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 2560, maxHeight: 1440), 1)
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 3840, maxHeight: 2160), 1)
	}

	// For a portrait camera the ceiling has no orientation of its own. A camera that also lists a
	// landscape format fitting as listed is judged as listed instead (beta's rule), which a portrait
	// ceiling reads the other way: the app's ceiling is always landscape.
	func testAPortraitCeilingIsReadTheSameAsALandscapeOneForAPortraitCamera() {
		let formats = [
			format(720, 1280, fps: [5...30]),
			format(1080, 1920, fps: [5...30]),
			format(2160, 3840, fps: [5...30]),
		]
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 1080, maxHeight: 1920), 1)
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 1920, maxHeight: 1080), 1)
		// With a landscape 1280x720 beside them, the landscape ceiling keeps beta's 1280x720.
		let withLandscape = [format(1280, 720, fps: [5...30])] + formats
		XCTAssertEqual(chooseCameraFormat(withLandscape, fps: 30, maxWidth: 1920, maxHeight: 1080), 0)
	}

	func testAPortraitFourKFormatIsChosenAtTheFourKCeiling() {
		XCTAssertEqual(
			chooseCameraFormat([format(2160, 3840, fps: [5...30])], fps: 30, maxWidth: 3840, maxHeight: 2160),
			0
		)
		// With a smaller portrait format on offer, the larger one still wins when it fits.
		let formats = [
			format(1080, 1920, fps: [5...30]),
			format(2160, 3840, fps: [5...30]),
		]
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 3840, maxHeight: 2160), 1)
	}

	func testAPortraitFourKFormatIsLeftOutAtTenEightyP() {
		let formats = [
			format(1080, 1920, fps: [5...30]),
			format(2160, 3840, fps: [5...30]),
		]
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 1920, maxHeight: 1080), 0)
		// The same camera also listing a smaller portrait format: the largest that fits wins.
		let withSmaller = [
			format(2160, 3840, fps: [5...30]),
			format(720, 1280, fps: [5...30]),
			format(1080, 1920, fps: [5...30]),
		]
		XCTAssertEqual(chooseCameraFormat(withSmaller, fps: 30, maxWidth: 1920, maxHeight: 1080), 2)
	}

	func testAPortraitFormatThatDoesNotFitFallsBackToTheSmallestThatRunsAtTheRate() {
		// Under a 1280x720 ceiling 1080x1920 does not fit (its long side is 1920 > 1280), and
		// neither does anything else that runs at 30; 720x1280 would fit but only runs at 24.
		// So the "nothing fits" rule applies: the smallest format that runs at the rate.
		let formats = [
			format(2160, 3840, fps: [5...30]),
			format(1440, 2560, fps: [5...30]),
			format(1080, 1920, fps: [5...30]),
			format(720, 1280, fps: [5...24]),
		]
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 1280, maxHeight: 720), 2)
	}

	func testALandscapeFormatKeepsBeingJudgedAsBefore() {
		let formats = [
			format(1280, 720, fps: [5...30]),
			format(1920, 1080, fps: [5...30]),
			format(2560, 1080, fps: [5...30]),
			format(3840, 2160, fps: [5...30]),
		]
		// An ultrawide format is still too wide for a 1080p ceiling, and 4K too big.
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 1920, maxHeight: 1080), 1)
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 2560, maxHeight: 1440), 2)
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 3840, maxHeight: 2160), 3)
	}

	/// The rule before portrait cameras (beta, 1.2.2): width against width, height against height.
	/// A tie between a format and its turned twin must still end as it did there.
	private func betaPick(_ candidates: [CameraFormatCandidate], fps: Double, maxWidth: Int, maxHeight: Int) -> Int? {
		let runs = { (c: CameraFormatCandidate) in
			c.frameRateRanges.contains { $0.lowerBound - 0.01 <= fps && fps <= $0.upperBound + 0.01 }
		}
		let fitting = candidates.indices.filter {
			runs(candidates[$0]) && candidates[$0].width <= max(1, maxWidth)
				&& candidates[$0].height <= max(1, maxHeight)
		}
		let pool = fitting.isEmpty
			? candidates.indices.filter { runs(candidates[$0]) }
				.sorted { candidates[$0].width * candidates[$0].height < candidates[$1].width * candidates[$1].height }
				.prefix(1).map { $0 }
			: fitting
		return pool.max { lhs, rhs in
			let a = candidates[lhs]
			let b = candidates[rhs]
			if a.width * a.height != b.width * b.height { return a.width * a.height < b.width * b.height }
			if a.isYCbCr420 != b.isYCbCr420 { return !a.isYCbCr420 }
			return lhs > rhs
		}
	}

	private let tiers = [(1920, 1080), (2560, 1440), (3840, 2160)]

	// A camera listing a format and its turned twin (1920x1080 and 1080x1920) ties on area once the
	// portrait one fits. Whatever order the camera lists them in, the landscape one is taken where
	// only it fitted before (1080p, 1440p), and the camera's own order still decides where both
	// fitted (2160p): the pick a landscape camera had on beta.
	func testATieWithItsTurnedTwinEndsAsBefore() {
		let landscape = format(1920, 1080, fps: [5...30])
		let portrait = format(1080, 1920, fps: [5...30])
		for (width, height) in tiers {
			for formats in [[landscape, portrait], [portrait, landscape]] {
				let picked = chooseCameraFormat(formats, fps: 30, maxWidth: width, maxHeight: height)
				XCTAssertEqual(picked, betaPick(formats, fps: 30, maxWidth: width, maxHeight: height), "\(width)x\(height) \(formats.map { "\($0.width)x\($0.height)" })")
			}
		}
		// Spelled out: the landscape twin at 1080p and 1440p in either order, the first listed at 2160p.
		XCTAssertEqual(chooseCameraFormat([portrait, landscape], fps: 30, maxWidth: 1920, maxHeight: 1080), 1)
		XCTAssertEqual(chooseCameraFormat([portrait, landscape], fps: 30, maxWidth: 2560, maxHeight: 1440), 1)
		XCTAssertEqual(chooseCameraFormat([landscape, portrait], fps: 30, maxWidth: 2560, maxHeight: 1440), 0)
		XCTAssertEqual(chooseCameraFormat([portrait, landscape], fps: 30, maxWidth: 3840, maxHeight: 2160), 0)
	}

	// The same at 1440p with its own twin (2560x1440 and 1440x2560), and with the two in different
	// pixel formats: fitting as listed outranks 4:2:0, which beta never compared across the twins
	// at 1080p or 1440p (only the landscape one fitted).
	func testEveryTieWithATurnedTwinEndsAsBeforeAtEveryTier() {
		let sizes = [(1920, 1080), (2560, 1440), (3840, 2160), (1280, 720)]
		for (long, short) in sizes {
			for (landscapeYUV, portraitYUV) in [(true, true), (false, true), (true, false), (false, false)] {
				let landscape = format(long, short, fps: [5...30], yuv: landscapeYUV)
				let portrait = format(short, long, fps: [5...30], yuv: portraitYUV)
				for formats in [[landscape, portrait], [portrait, landscape]] {
					for (width, height) in tiers {
						XCTAssertEqual(
							chooseCameraFormat(formats, fps: 30, maxWidth: width, maxHeight: height),
							betaPick(formats, fps: 30, maxWidth: width, maxHeight: height),
							"\(long)x\(short) yuv \(landscapeYUV)/\(portraitYUV) at \(width)x\(height), portrait first: \(formats[0].height > formats[0].width)"
						)
					}
				}
			}
		}
		// The case that pins where the rule sits: an MJPEG landscape and a 4:2:0 portrait at 1080p.
		let mixed = [format(1920, 1080, fps: [5...30], yuv: false), format(1080, 1920, fps: [5...30], yuv: true)]
		XCTAssertEqual(chooseCameraFormat(mixed, fps: 30, maxWidth: 1920, maxHeight: 1080), 0)
		// Both fitted on beta at 2160p, so 4:2:0 still wins there.
		XCTAssertEqual(chooseCameraFormat(mixed, fps: 30, maxWidth: 3840, maxHeight: 2160), 1)
	}

	// A camera that lists a landscape format fitting the ceiling as listed is judged exactly as on
	// beta, even when a portrait format beside it is larger: the portrait rule is only for a camera
	// with nothing landscape to offer at that preset.
	func testALandscapeFormatThatFitsKeepsBetasPickOverALargerPortraitOne() {
		XCTAssertEqual(chooseCameraFormat([format(1280, 720, fps: [5...30]), format(2160, 3840, fps: [5...30])], fps: 30, maxWidth: 3840, maxHeight: 2160), 0)
		XCTAssertEqual(chooseCameraFormat([format(1280, 720, fps: [5...30]), format(1440, 2560, fps: [5...30])], fps: 30, maxWidth: 2560, maxHeight: 1440), 0)
		XCTAssertEqual(chooseCameraFormat([format(1440, 1080, fps: [5...30]), format(1080, 1920, fps: [5...30])], fps: 30, maxWidth: 1920, maxHeight: 1080), 0)
		// The same against beta's rule, over mixed lists, in both orders, at every tier.
		let mixes: [[CameraFormatCandidate]] = [
			[format(1280, 720, fps: [5...30]), format(2160, 3840, fps: [5...30])],
			[format(1280, 720, fps: [5...30]), format(1440, 2560, fps: [5...30]), format(1080, 1920, fps: [5...30])],
			[format(1440, 1080, fps: [5...30]), format(1080, 1920, fps: [5...30], yuv: false)],
			[format(640, 480, fps: [5...30], yuv: false), format(1080, 1920, fps: [5...30]), format(1920, 1080, fps: [5...30])],
			[format(1920, 1080, fps: [5...30]), format(2160, 3840, fps: [5...30]), format(3840, 2160, fps: [5...24])],
		]
		for mix in mixes {
			for formats in [mix, mix.reversed()] {
				for (width, height) in tiers {
					XCTAssertEqual(
						chooseCameraFormat(formats, fps: 30, maxWidth: width, maxHeight: height),
						betaPick(formats, fps: 30, maxWidth: width, maxHeight: height),
						"\(formats.map { "\($0.width)x\($0.height)" }) at \(width)x\(height)"
					)
				}
			}
		}
	}

	// A camera that only delivers portrait formats is still driven at its best one at every tier.
	func testAPortraitOnlyCameraKeepsItsBestFormatAtEveryTier() {
		let formats = [format(720, 1280, fps: [5...30]), format(1080, 1920, fps: [5...30])]
		for (width, height) in tiers {
			XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: width, maxHeight: height), 1)
		}
		let fourK = [format(1080, 1920, fps: [5...30]), format(2160, 3840, fps: [5...30])]
		XCTAssertEqual(chooseCameraFormat(fourK, fps: 30, maxWidth: 1920, maxHeight: 1080), 0)
		XCTAssertEqual(chooseCameraFormat(fourK, fps: 30, maxWidth: 2560, maxHeight: 1440), 0)
		XCTAssertEqual(chooseCameraFormat(fourK, fps: 30, maxWidth: 3840, maxHeight: 2160), 1)
		// Only a portrait 4K format: taken at 4K, and the only one at the lower tiers too.
		for (width, height) in tiers {
			XCTAssertEqual(chooseCameraFormat([format(2160, 3840, fps: [5...30])], fps: 30, maxWidth: width, maxHeight: height), 0)
		}
	}

	func testFourTwoZeroBeatsMJPEGAtTheSameSize() {
		let formats = [
			format(1920, 1080, fps: [30...30], yuv: false),
			format(1920, 1080, fps: [30...30], yuv: true),
		]
		XCTAssertEqual(chooseCameraFormat(formats, fps: 30, maxWidth: 3840, maxHeight: 2160), 1)
	}

	func testNoFormatAtThirtyKeepsTheCamerasOwn() {
		XCTAssertNil(chooseCameraFormat([format(1920, 1080, fps: [25...25])], fps: 30, maxWidth: 3840, maxHeight: 2160))
	}

	func testTheCameraIsFoundByNameEvenWithUSBIds() {
		let devices = [(id: "a", name: "FaceTime HD Camera"), (id: "b", name: "Elgato Facecam")]
		XCTAssertEqual(chooseCameraDevice(devices, requestedID: "hash", requestedName: "Elgato Facecam (0fd9:0078)"), 1)
		XCTAssertEqual(chooseCameraDevice(devices, requestedID: "b", requestedName: nil), 1)
		XCTAssertEqual(chooseCameraDevice(devices, requestedID: nil, requestedName: "Gone"), 0)
		XCTAssertNil(chooseCameraDevice([], requestedID: nil, requestedName: nil))
	}
}
