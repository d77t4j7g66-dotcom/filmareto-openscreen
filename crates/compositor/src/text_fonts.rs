//! Les polices du texte (sous-titres et annotations) : celles que l'app embarque, et elles seules.
//!
//! Les trois backends cherchaient la famille demandée parmi les polices INSTALLÉES sur la
//! machine, alors que l'app proposait des familles qu'elle n'installait nulle part. Sur une
//! machine qui ne les avait pas, chaque choix retombait sur la même police de repli, et changer
//! de police ne changeait rien à l'écran.
//!
//! Les fichiers vivent dans `public/fonts`. L'app pose `OPENSCREEN_FONTS_DIR` sur leur dossier
//! avant de charger l'addon (`compositorViewService.ts`, même contrat que `ORT_DYLIB_PATH`), et
//! chaque backend les charge pour ce processus seulement, sans rien installer. Et nos fichiers
//! gagnent toujours contre une police installée du même nom, sinon le rendu dépendrait encore
//! de la machine : collection privée pour DirectWrite, descripteurs tirés des fichiers pour
//! CoreText, faces homonymes du système retirées de la base `fontdb` pour cosmic-text.
//!
//! Sans la variable (POC, addon chargé hors de l'app), la liste est vide et le texte se dessine
//! avec les polices du système, comme avant.

use std::path::{Path, PathBuf};

/// Posée par l'app : le dossier des polices embarquées.
pub const FONTS_DIR_ENV: &str = "OPENSCREEN_FONTS_DIR";

/// Les fichiers de police embarqués, ou aucun si l'app n'a pas indiqué leur dossier.
pub fn embedded_font_files() -> Vec<PathBuf> {
    std::env::var_os(FONTS_DIR_ENV)
        .map(|dir| font_files_in(Path::new(&dir)))
        .unwrap_or_default()
}

/// Les `.ttf` et `.otf` de `dir`, triés. Le dossier porte aussi les licences OFL, qui ne sont
/// pas des polices. Un dossier illisible donne une liste vide : mieux vaut les polices du
/// système que pas de texte du tout.
pub fn font_files_in(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            let ext = path.extension().and_then(|ext| ext.to_str()).unwrap_or_default();
            ext.eq_ignore_ascii_case("ttf") || ext.eq_ignore_ascii_case("otf")
        })
        .collect();
    files.sort();
    files
}

/// `public/fonts` du dépôt, pour les tests des trois backends.
#[cfg(test)]
pub(crate) fn repo_fonts_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../public/fonts")
}

/// Les familles embarquées en deux fichiers (régulier et gras), telles que l'app les stocke.
/// Miroir de `TEXT_FONT_FAMILIES` (`src/lib/textFonts.ts`), dont le test vérifie que chaque
/// fichier porte bien ce nom. Avec `SINGLE_FACE_FAMILIES`, elles forment la liste entière.
pub const SHIPPED_FAMILIES: [&str; 7] =
    ["Inter", "Geologica", "Open Sans Condensed", "Lora", "Oswald", "Caveat", "IBM Plex Mono"];

/// Les polices de titre : un seul fichier chacune, dessiné à n'importe quelle graisse
/// (`SINGLE_FACE_FILES` dans `textFonts.ts`).
pub const SINGLE_FACE_FAMILIES: [&str; 12] = [
    "Geologica Black",
    "LT Superior Black",
    "Open Sans Condensed ExtraBold",
    "Source Sans Black",
    "Lato Black",
    "Manrope ExtraBold",
    "Syne ExtraBold",
    "Oi",
    "LT Remark Black Italic",
    "LT Remark Italic",
    "Pixeloid Sans",
    "Source Code Pro",
];

/// `true` si `family` est l'une des polices que l'app embarque.
pub fn is_shipped_family(family: &str) -> bool {
    SHIPPED_FAMILIES.contains(&family) || SINGLE_FACE_FAMILIES.contains(&family)
}

/// La famille dans laquelle un texte se dessine sur un backend qui ne sait pas demander au
/// système ce qu'il a d'installé (Linux, Windows) : une famille qui n'est pas embarquée, et un
/// repli embarqué que le texte demande, donnent le repli. Sans repli, la famille est gardée telle
/// quelle : un vieux projet dessine comme avant. macOS décide autrement (`system_font_installed`,
/// qui laisse passer une police installée).
pub fn drawn_family<'a>(family: &'a str, fallback: Option<&'a str>) -> &'a str {
    match fallback {
        Some(fallback) if !is_shipped_family(family) && is_shipped_family(fallback) => fallback,
        _ => family,
    }
}

/// Whether the compositor can draw the font `name`, for the pane's missing-font note: a family the
/// app ships, or a font the platform has. The shipped families come first because they are loaded
/// from their own files and never registered with the system, so asking the OS would call one
/// "missing" on a Mac that does not have it installed, while the export draws it. Same on every
/// platform, so the pane says what the export draws.
pub fn system_font_installed(name: &str) -> bool {
    drawable(name, installed_in_the_os)
}

/// `name` is drawable when it ships, and otherwise when `in_the_os` says the platform has it.
fn drawable(name: &str, in_the_os: impl FnOnce(&str) -> bool) -> bool {
    is_shipped_family(name) || in_the_os(name)
}

/// macOS asks CoreText (`text_macos::system_font_installed`), which compares names because it
/// never fails on a missing font.
#[cfg(target_os = "macos")]
fn installed_in_the_os(name: &str) -> bool {
    crate::text::system_font_installed(name)
}

/// Windows and Linux cannot ask the OS what is installed, and `drawn_family` draws the fallback
/// for a family that does not ship in text that carries a fallback (the text of a look does): so
/// such a family is missing there.
#[cfg(not(target_os = "macos"))]
fn installed_in_the_os(_name: &str) -> bool {
    false
}

/// Chaque famille se voit : deux familles se confondent quand elles dessinent le même bloc,
/// même largeur ET même hauteur à 2 % près, et un repli commun les confondrait toutes. La
/// largeur seule ne suffit pas : Inter et Lora ne diffèrent que d'1 % sur « Hamburgefonstiv ».
#[cfg(test)]
pub(crate) fn assert_distinct_blocks(blocks: &[(&str, f32, f32)]) {
    let close = |a: f32, b: f32| (a - b).abs() <= a.min(b) * 0.02;
    for (i, (a, wa, ha)) in blocks.iter().enumerate() {
        for (b, wb, hb) in &blocks[i + 1..] {
            assert!(
                !(close(*wa, *wb) && close(*ha, *hb)),
                "{a} et {b} dessinent le même bloc : {blocks:?}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_font_files_of_the_directory_are_registered() {
        let dir = repo_fonts_dir();
        let files = font_files_in(&dir);
        // Régulier et gras de chaque famille, plus les polices de titre : un seul fichier chacune.
        assert_eq!(
            files.len(),
            SHIPPED_FAMILIES.len() * 2 + SINGLE_FACE_FAMILIES.len(),
            "{files:?}"
        );
        assert!(files.iter().all(|f| f.extension().is_some_and(|e| e == "ttf" || e == "otf")));
        // Les licences sont bien là, et bien écartées.
        let licences = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "txt"))
            .count();
        assert_eq!(licences, SHIPPED_FAMILIES.len() + SINGLE_FACE_FAMILIES.len());
    }

    /// The app offers 19 families (`TEXT_FONT_FAMILIES`, `src/lib/textFonts.ts`); the compositor
    /// must know exactly those, or a family that ships would be taken for a missing one.
    #[test]
    fn the_shipped_families_are_the_ones_the_app_offers() {
        let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/lib/textFonts.ts");
        let source = std::fs::read_to_string(file).unwrap();
        let list = source
            .split("TEXT_FONT_FAMILIES = [")
            .nth(1)
            .and_then(|rest| rest.split("] as const").next())
            .expect("TEXT_FONT_FAMILIES in textFonts.ts");
        let mut offered: Vec<&str> = list
            .lines()
            .filter_map(|line| line.trim().strip_prefix('"')?.strip_suffix("\","))
            .collect();
        let mut known: Vec<&str> =
            SHIPPED_FAMILIES.iter().chain(SINGLE_FACE_FAMILIES.iter()).copied().collect();
        offered.sort();
        known.sort();
        assert_eq!(known, offered);
    }

    /// The Linux and Windows backends cannot ask the OS what is installed: a family that does not
    /// ship is drawn in the fallback, but only when the text carries one.
    #[test]
    fn a_family_that_does_not_ship_is_drawn_in_the_fallback_only_when_one_is_given() {
        assert_eq!(drawn_family("CF Asty Std Black", Some("Geologica Black")), "Geologica Black");
        assert_eq!(drawn_family("CF Asty Std Black", None), "CF Asty Std Black");
        // A family that ships is never replaced: one of the seven pairs, and one of the titles.
        assert_eq!(drawn_family("Inter", Some("Geologica Black")), "Inter");
        assert_eq!(drawn_family("Lato Black", Some("Geologica Black")), "Lato Black");
        // A fallback that does not ship is no fallback.
        assert_eq!(drawn_family("CF Asty Std Black", Some("Helvetica")), "CF Asty Std Black");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn on_a_mac_the_machine_is_asked() {
        assert!(system_font_installed("Helvetica"));
        // CoreText answers Helvetica for a name it does not know: that is "not installed".
        assert!(!system_font_installed("No Such Font 7e1c9"));
    }

    /// The question is "can the compositor draw this font", and the platform check only decides
    /// for a family the app does not ship.
    #[test]
    fn a_shipped_family_is_drawable_whatever_the_system_says() {
        // The system lacks every font: a shipped family is still drawable, from its own file.
        assert!(drawable("Inter", |_| false));
        assert!(drawable("Geologica Black", |_| false));
        // A family that does not ship is up to the platform check, and to it alone.
        assert!(!drawable("CF Asty Std Black", |_| false));
        assert!(drawable("CF Asty Std Black", |_| true));
        // A shipped family never needs to ask.
        assert!(drawable("Lato Black", |_| unreachable!("a shipped family is not asked about")));
    }

    #[test]
    fn a_shipped_family_is_installed_on_every_platform() {
        assert!(system_font_installed("Inter"));
        assert!(system_font_installed("Geologica Black"));
    }

    /// Windows and Linux cannot ask the OS what is installed, and `drawn_family` draws the
    /// fallback for a family that does not ship in text that carries a fallback (the text of a
    /// look does): so those names are missing there.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn elsewhere_a_family_that_does_not_ship_is_missing() {
        assert!(!system_font_installed("CF Asty Std Black"));
        assert!(!system_font_installed("Helvetica"));
    }

    #[test]
    fn a_missing_directory_means_system_fonts_not_a_failure() {
        assert!(font_files_in(Path::new("/definitely/not/a/fonts/dir")).is_empty());
    }
}
