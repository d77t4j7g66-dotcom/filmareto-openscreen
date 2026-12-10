// Unit test for the DTW alignment-heads selection (src/dtw_preset.h). No test
// framework, no model files, no linking against whisper: the header is plain C++
// plus the enum from whisper.h, so this builds with one compiler call:
//
//   c++ -std=c++20 -I <whisper.cpp>/include -I <whisper.cpp>/ggml/include -I src
//       tests/dtw_preset_test.cpp -o /tmp/dtw_preset_test   (one command line)
//
// or through CMake with -DOSC_BUILD_TESTS=ON (target `dtw-preset-test`, run by ctest).

#include "dtw_preset.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <string>

namespace {

int failures = 0;

#define CHECK(cond)                                                              \
	do {                                                                         \
		if (!(cond)) {                                                           \
			std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
			++failures;                                                          \
		}                                                                        \
	} while (0)

constexpr int32_t kMagic = 0x67676d6c;  // GGML_FILE_MAGIC

// The header of a whisper GGML file: the magic, then eleven int32 hparams.
void write_header(const std::filesystem::path& path, int32_t magic, int32_t n_vocab,
                  int32_t n_audio_layer, int32_t n_text_layer, int32_t n_mels,
                  int32_t ftype = 8 /* q8_0 */ + 2000 /* quantization version */,
                  size_t keep_ints = 12) {
	const int32_t v[12] = {magic,         n_vocab,        1500,   /* n_audio_ctx */
	                       768,           12,             n_audio_layer,
	                       448,           768,            12,     /* n_text_ctx .. n_text_head */
	                       n_text_layer,  n_mels,         ftype};
	std::ofstream f(path, std::ios::binary | std::ios::trunc);
	f.write(reinterpret_cast<const char*>(v), static_cast<std::streamsize>(keep_ints * sizeof(int32_t)));
}

osc::DtwPick pick(int32_t n_vocab, int32_t n_audio_layer, int32_t n_text_layer, int32_t n_mels) {
	return osc::pick_dtw_preset(osc::WhisperHparams{n_vocab, n_audio_layer, n_text_layer, n_mels});
}

void test_pick() {
	// Multilingual: 51865 tokens, 80 mel bins. The library's own model types by
	// layer count: tiny 4, base 6, small 12, medium 24, large 32.
	CHECK(pick(51865, 4, 4, 80).preset == WHISPER_AHEADS_TINY);
	CHECK(pick(51865, 6, 6, 80).preset == WHISPER_AHEADS_BASE);
	CHECK(pick(51865, 12, 12, 80).preset == WHISPER_AHEADS_SMALL);
	CHECK(pick(51865, 24, 24, 80).preset == WHISPER_AHEADS_MEDIUM);

	// English-only: the vocabulary has one token fewer, and has its own heads.
	CHECK(pick(51864, 4, 4, 80).preset == WHISPER_AHEADS_TINY_EN);
	CHECK(pick(51864, 6, 6, 80).preset == WHISPER_AHEADS_BASE_EN);
	CHECK(pick(51864, 12, 12, 80).preset == WHISPER_AHEADS_SMALL_EN);
	CHECK(pick(51864, 24, 24, 80).preset == WHISPER_AHEADS_MEDIUM_EN);

	// Large: v3 and v3-turbo are told apart by the header (128 mel bins, one more
	// token, and a 4-layer decoder for the turbo). v1 and v2 share a header, so
	// they get the v2 heads, the ones in use.
	CHECK(pick(51866, 32, 32, 128).preset == WHISPER_AHEADS_LARGE_V3);
	CHECK(pick(51866, 32, 4, 128).preset == WHISPER_AHEADS_LARGE_V3_TURBO);
	CHECK(pick(51865, 32, 32, 80).preset == WHISPER_AHEADS_LARGE_V2);

	// Anything else keeps what the helper has always used: the small heads.
	CHECK(pick(51865, 32, 2, 128).preset == WHISPER_AHEADS_SMALL);   // a distilled decoder
	CHECK(pick(51865, 8, 8, 80).preset == WHISPER_AHEADS_SMALL);     // not a layer count we know
	CHECK(pick(12345, 12, 12, 80).preset == WHISPER_AHEADS_SMALL);   // not a whisper vocabulary
	CHECK(pick(51865, 24, 12, 80).preset == WHISPER_AHEADS_SMALL);   // encoder and decoder disagree
	CHECK(pick(51865, 12, 12, 128).preset == WHISPER_AHEADS_SMALL);  // small never has 128 mel bins
	CHECK(pick(51866, 24, 24, 80).preset == WHISPER_AHEADS_SMALL);

	// The log line names the choice and says why.
	const osc::DtwPick medium = pick(51865, 24, 24, 80);
	CHECK(medium.name == "MEDIUM");
	CHECK(medium.reason.find("24") != std::string::npos);
	const osc::DtwPick other = pick(51865, 8, 8, 80);
	CHECK(other.name == "SMALL");
	CHECK(other.reason.find("fallback") != std::string::npos);
}

void test_read_header() {
	const auto dir = std::filesystem::temp_directory_path() / "osc-dtw-preset-test";
	std::filesystem::create_directories(dir);
	const auto file = dir / "model.bin";
	osc::WhisperHparams hp;

	write_header(file, kMagic, 51865, 24, 24, 80);
	CHECK(osc::read_whisper_hparams(file.string(), hp));
	CHECK(hp.n_vocab == 51865 && hp.n_audio_layer == 24 && hp.n_text_layer == 24 && hp.n_mels == 80);

	// The ftype field (quantization) does not matter: only the four sizes are read.
	write_header(file, kMagic, 51866, 32, 4, 128, 1 /* f16 */);
	CHECK(osc::read_whisper_hparams(file.string(), hp));
	CHECK(hp.n_vocab == 51866 && hp.n_audio_layer == 32 && hp.n_text_layer == 4 && hp.n_mels == 128);

	// Not a GGML file, a cut-off header, a file that is not there: false, never a crash.
	write_header(file, 0x12345678, 51865, 12, 12, 80);
	CHECK(!osc::read_whisper_hparams(file.string(), hp));
	write_header(file, kMagic, 51865, 12, 12, 80, 2008, 7);
	CHECK(!osc::read_whisper_hparams(file.string(), hp));
	CHECK(!osc::read_whisper_hparams((dir / "missing.bin").string(), hp));

	// pick_dtw_preset_for_model puts the two together, and falls back when unreadable.
	write_header(file, kMagic, 51865, 24, 24, 80);
	CHECK(osc::pick_dtw_preset_for_model(file.string()).preset == WHISPER_AHEADS_MEDIUM);
	write_header(file, 0x12345678, 51865, 24, 24, 80);
	const osc::DtwPick bad = osc::pick_dtw_preset_for_model(file.string());
	CHECK(bad.preset == WHISPER_AHEADS_SMALL);
	CHECK(bad.reason.find("unreadable") != std::string::npos);

	std::filesystem::remove_all(dir);
}

}  // namespace

int main() {
	test_pick();
	test_read_header();
	if (failures) {
		std::fprintf(stderr, "%d check(s) failed\n", failures);
		return 1;
	}
	std::puts("dtw_preset_test: all checks passed");
	return 0;
}
