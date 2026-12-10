// Names the graphics folder works with. No Electron import here, so it can be tested.

/** A font file's family as a composition names it: `GeologicaBlack-Regular.ttf` is "Geologica Black". */
export function fontFamilyOfFile(file: string): { family: string; weight: number } | null {
	const match = /^([A-Za-z0-9]+)-(Regular|Bold)\.(ttf|otf)$/.exec(file);
	if (!match) return null;
	return {
		family: match[1].replace(/([a-z])([A-Z])/g, "$1 $2"),
		weight: match[2] === "Bold" ? 700 : 400,
	};
}

/** A template's id as `user:<folder>` once written: the folder a name becomes. */
export function templateFolderOf(name: string): string {
	return (
		greekToLatin(name)
			.normalize("NFD")
			.replace(/[\u0300-\u036f]/g, "")
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 48) || "graphic"
	);
}

const GREEK: Record<string, string> = {
	α: "a",
	β: "v",
	γ: "g",
	δ: "d",
	ε: "e",
	ζ: "z",
	η: "i",
	θ: "th",
	ι: "i",
	κ: "k",
	λ: "l",
	μ: "m",
	ν: "n",
	ξ: "x",
	ο: "o",
	π: "p",
	ρ: "r",
	σ: "s",
	ς: "s",
	τ: "t",
	υ: "y",
	φ: "f",
	χ: "ch",
	ψ: "ps",
	ω: "o",
};

/** Greek letters in Latin, so a Greek name still makes a folder of its own. */
function greekToLatin(name: string): string {
	return name
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[α-ω]/g, (letter) => GREEK[letter] ?? letter);
}
