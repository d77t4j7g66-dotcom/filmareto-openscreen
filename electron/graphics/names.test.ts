import { describe, expect, it } from "vitest";
import { fontFamilyOfFile, templateFolderOf } from "./names";

describe("fontFamilyOfFile", () => {
	it("names a shipped font file the way a composition asks for it", () => {
		expect(fontFamilyOfFile("GeologicaBlack-Regular.ttf")).toEqual({
			family: "Geologica Black",
			weight: 400,
		});
		expect(fontFamilyOfFile("Inter-Bold.ttf")).toEqual({ family: "Inter", weight: 700 });
		expect(fontFamilyOfFile("Inter-OFL.txt")).toBeNull();
	});
});

describe("templateFolderOf", () => {
	it("makes a safe folder of any name, Greek included", () => {
		expect(templateFolderOf("Subscribe Card")).toBe("subscribe-card");
		expect(templateFolderOf("../../etc")).toBe("etc");
		expect(templateFolderOf("Κάθε 24 ώρες")).toBe("kathe-24-ores");
		expect(templateFolderOf("Συνδρομή")).toBe("syndromi");
		expect(templateFolderOf("!!!")).toBe("graphic");
	});
});
