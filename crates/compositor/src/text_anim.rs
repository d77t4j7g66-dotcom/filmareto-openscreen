//! Animations d'apparition du texte d'annotation.
//!
//! Port VERBATIM de `src/lib/annotationTextAnimation.ts` : même durée, mêmes easings, mêmes
//! amplitudes. Les sept animations étaient déjà nommées dans le schéma, traduites dans les treize
//! langues et transportées jusqu'ici par la scène — mais rien ne les jouait. Reprendre les
//! constantes du TS plutôt que d'en réinventer garantit qu'un projet fait à l'époque de l'aperçu
//! DOM s'anime toujours pareil.

/// Les décalages ci-dessous sont exprimés en px À CETTE HAUTEUR : l'appelant les met à l'échelle
/// de la sortie, exactement comme la taille de police (cf. `annotationScale.ts`). En pixels
/// absolus, la même animation sauterait de deux fois plus haut dans un rendu 4K que dans l'aperçu.
pub const ANIMATION_REFERENCE_HEIGHT: f32 = 1080.0;

pub const TEXT_ANIMATION_DURATION_MS: f32 = 700.0;

/// Sortie automatique : la même courbe que l'entrée, jouée à rebours et plus vite. Sans elle, la
/// fin de l'annotation est une coupe sèche alors que son arrivée est animée.
pub const TEXT_EXIT_DURATION_MS: f32 = 300.0;

pub const WORD_POP_DURATION_MS: f32 = 150.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextAnimationState {
    pub opacity: f32,
    pub scale: f32,
    pub translate_x: f32,
    pub translate_y: f32,
    /// Fraction du bloc révélée depuis la gauche (machine à écrire). 1 = tout visible.
    pub reveal: f32,
}

impl TextAnimationState {
    /// L'état « rien à animer » — aussi celui d'une animation inconnue ou absente.
    pub const IDLE: TextAnimationState =
        TextAnimationState { opacity: 1.0, scale: 1.0, translate_x: 0.0, translate_y: 0.0, reveal: 1.0 };
}

fn clamp01(v: f32) -> f32 {
    v.clamp(0.0, 1.0)
}

fn ease_out_cubic(v: f32) -> f32 {
    let t = clamp01(v);
    1.0 - (1.0 - t).powi(3)
}

fn ease_out_back(v: f32) -> f32 {
    let t = clamp01(v);
    const C1: f32 = 1.70158;
    const C3: f32 = C1 + 1.0;
    1.0 + C3 * (t - 1.0).powi(3) + C1 * (t - 1.0).powi(2)
}

/// État de l'animation `animation` après `elapsed_ms` depuis le début d'une annotation qui dure
/// `region_ms` au total.
///
/// L'entrée dure `TEXT_ANIMATION_DURATION_MS`, la sortie `TEXT_EXIT_DURATION_MS` et rejoue la même
/// courbe à rebours. Une région plus courte que les deux réunies partage son temps entre elles au
/// prorata : le texte atteint son état plein à la jonction au lieu d'être coupé en pleine entrée.
/// `pulse` est une emphase, pas une entrée : il n'a pas de sortie.
///
/// Les longueurs par défaut : c'est `text_animation_timed` sans longueur à lui. Windows et Linux
/// l'appellent encore et dessinent donc ces longueurs-là.
pub fn text_animation_state(
    animation: Option<&str>,
    elapsed_ms: f32,
    region_ms: f32,
) -> TextAnimationState {
    text_animation_timed(animation, elapsed_ms, region_ms, None, None)
}

/// `text_animation_state` avec les deux longueurs que l'appelant peut imposer : celles d'un
/// sous-titre (8 images à l'entrée, six à la sortie), bien plus courtes que les constantes d'une
/// annotation. Aucune nouvelle courbe : c'est la même `ease_out_cubic` (`power3.out`) à l'entrée,
/// rejouée à rebours à la sortie.
///
/// - `None` : la constante d'aujourd'hui (`TEXT_ANIMATION_DURATION_MS`, `TEXT_EXIT_DURATION_MS`).
/// - `Some(0.0)` : ce bout n'a pas de mouvement (le texte est entier dès la première milliseconde,
///   ou jusqu'à la dernière).
/// - Une région plus courte que les deux longueurs réunies les raccourcit au prorata, comme avec
///   les constantes.
///
/// `word-pop` et `pulse` n'ont pas de longueurs à eux : ils les ignorent.
pub fn text_animation_timed(
    animation: Option<&str>,
    elapsed_ms: f32,
    region_ms: f32,
    enter_ms: Option<f32>,
    exit_ms: Option<f32>,
) -> TextAnimationState {
    let name = animation.unwrap_or("none");
    if name == "none" {
        return TextAnimationState::IDLE;
    }
    // Un sous-titre change à chaque mot : il entre en un éclair et ne sort pas, le suivant le
    // remplace.
    if name == "word-pop" {
        let t = clamp01(elapsed_ms.max(0.0) / WORD_POP_DURATION_MS);
        return TextAnimationState {
            opacity: clamp01(t * 2.5),
            scale: 0.86 + 0.14 * ease_out_back(t),
            translate_y: (1.0 - ease_out_cubic(t)) * 16.0,
            ..TextAnimationState::IDLE
        };
    }
    let region_ms = region_ms.max(0.0);
    let ramp = |t: f32, len: f32| if len > 0.0 { clamp01(t / len) } else { 1.0 };
    let progress = if name == "pulse" {
        // Pas de sortie à qui céder du temps : le pulse garde sa durée pleine, comme avant.
        ramp(elapsed_ms.max(0.0), TEXT_ANIMATION_DURATION_MS)
    } else {
        let enter_len = enter_ms.unwrap_or(TEXT_ANIMATION_DURATION_MS).max(0.0);
        let exit_len = exit_ms.unwrap_or(TEXT_EXIT_DURATION_MS).max(0.0);
        let together = enter_len + exit_len;
        // Deux longueurs nulles : rien à partager, et pas de division par zéro.
        let share = if together > 0.0 { (region_ms / together).min(1.0) } else { 1.0 };
        let enter = ramp(elapsed_ms.max(0.0), enter_len * share);
        let exit = ramp(region_ms - elapsed_ms, exit_len * share);
        // Les deux rampes valent 1 à la jonction : prendre la plus petite suffit à les enchaîner.
        enter.min(exit)
    };
    let eased = ease_out_cubic(progress);
    match name {
        "fade" => TextAnimationState { opacity: eased, ..TextAnimationState::IDLE },
        "rise" => TextAnimationState {
            opacity: eased,
            translate_y: (1.0 - eased) * 18.0,
            ..TextAnimationState::IDLE
        },
        "pop" => TextAnimationState {
            opacity: eased,
            scale: ease_out_back(progress).max(0.72),
            ..TextAnimationState::IDLE
        },
        "slide-left" => TextAnimationState {
            opacity: eased,
            translate_x: (1.0 - eased) * -28.0,
            ..TextAnimationState::IDLE
        },
        "typewriter" => TextAnimationState { reveal: progress, ..TextAnimationState::IDLE },
        "pulse" => TextAnimationState {
            scale: 1.0 + (progress * std::f32::consts::PI).sin() * 0.06,
            ..TextAnimationState::IDLE
        },
        // Un nom inconnu (projet plus récent que ce binaire) montre le texte tel quel plutôt que
        // de le faire disparaître.
        _ => TextAnimationState::IDLE,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Une région assez longue pour que ni l'entrée ni la sortie ne soient raccourcies.
    const LONG: f32 = 10_000.0;

    #[test]
    fn no_animation_shows_the_text_as_is() {
        for at in [0.0, 350.0, 5000.0] {
            assert_eq!(text_animation_state(None, at, LONG), TextAnimationState::IDLE);
            assert_eq!(text_animation_state(Some("none"), at, LONG), TextAnimationState::IDLE);
        }
    }

    #[test]
    fn an_unknown_name_shows_the_text_rather_than_hiding_it() {
        // Le pire comportement serait une opacité 0 : l'annotation disparaîtrait sans explication.
        assert_eq!(text_animation_state(Some("kenburns"), 0.0, LONG), TextAnimationState::IDLE);
    }

    #[test]
    fn every_animation_settles_on_the_plain_text() {
        // Propriété qui compte le plus : passée la durée, aucune animation ne laisse de trace.
        for name in ["fade", "rise", "pop", "slide-left", "typewriter", "pulse"] {
            let end = text_animation_state(Some(name), TEXT_ANIMATION_DURATION_MS + 1.0, LONG);
            assert!((end.opacity - 1.0).abs() < 1e-3, "{name} : opacité {}", end.opacity);
            assert!((end.scale - 1.0).abs() < 1e-3, "{name} : échelle {}", end.scale);
            assert!(end.translate_x.abs() < 1e-3 && end.translate_y.abs() < 1e-3, "{name} : décalé");
            assert!((end.reveal - 1.0).abs() < 1e-3, "{name} : révélation {}", end.reveal);
        }
    }

    #[test]
    fn fade_and_rise_start_invisible_and_below() {
        let fade = text_animation_state(Some("fade"), 0.0, LONG);
        assert_eq!(fade.opacity, 0.0);
        let rise = text_animation_state(Some("rise"), 0.0, LONG);
        assert_eq!(rise.opacity, 0.0);
        assert!((rise.translate_y - 18.0).abs() < 1e-3, "part de 18px plus bas");
    }

    #[test]
    fn slide_left_enters_from_the_right() {
        // Signe négatif = le texte commence décalé vers la gauche et revient, comme le TS.
        let s = text_animation_state(Some("slide-left"), 0.0, LONG);
        assert!((s.translate_x + 28.0).abs() < 1e-3, "translate_x = {}", s.translate_x);
    }

    #[test]
    fn pop_overshoots_then_comes_back() {
        // easeOutBack dépasse 1 avant de retomber : c'est ce qui donne le « pop ».
        let mid = (0..=100)
            .map(|i| text_animation_state(Some("pop"), i as f32 * 7.0, LONG).scale)
            .fold(0.0f32, f32::max);
        assert!(mid > 1.0, "aucun dépassement : échelle max {mid}");
        assert!(text_animation_state(Some("pop"), 0.0, LONG).scale >= 0.72, "plancher du TS respecté");
    }

    #[test]
    fn pulse_swells_in_the_middle_and_never_moves() {
        let mid = text_animation_state(Some("pulse"), TEXT_ANIMATION_DURATION_MS * 0.5, LONG);
        assert!((mid.scale - 1.06).abs() < 1e-3, "échelle {}", mid.scale);
        assert_eq!(mid.opacity, 1.0);
        assert_eq!(mid.translate_x, 0.0);
    }

    #[test]
    fn typewriter_reveals_linearly_and_only_from_the_left() {
        for (at, expected) in [(0.0, 0.0), (175.0, 0.25), (350.0, 0.5), (700.0, 1.0)] {
            let s = text_animation_state(Some("typewriter"), at, LONG);
            assert!((s.reveal - expected).abs() < 1e-3, "à {at}ms : {}", s.reveal);
            // Le texte reste opaque : c'est la largeur qui se dévoile, pas l'alpha (l'aperçu DOM
            // faisait exactement ça avec un `inset()`).
            assert_eq!(s.opacity, 1.0);
        }
    }

    #[test]
    fn a_negative_elapsed_time_is_the_start_not_the_end() {
        // Peut arriver d'une frame calculée juste avant le début de l'annotation.
        assert_eq!(text_animation_state(Some("fade"), -50.0, LONG).opacity, 0.0);
    }

    #[test]
    fn every_entrance_leaves_the_way_it_came() {
        // La sortie rejoue l'entrée à rebours : en fin de région, on retrouve l'état initial.
        for name in ["fade", "rise", "pop", "slide-left", "typewriter"] {
            let start = text_animation_state(Some(name), 0.0, LONG);
            let end = text_animation_state(Some(name), LONG, LONG);
            assert_eq!(start, end, "{name}");
            // Et à mi-sortie, on retrouve l'entrée au même avancement.
            let half_exit =
                text_animation_state(Some(name), LONG - TEXT_EXIT_DURATION_MS * 0.5, LONG);
            let half_enter =
                text_animation_state(Some(name), TEXT_ANIMATION_DURATION_MS * 0.5, LONG);
            assert_eq!(half_exit, half_enter, "{name}");
        }
    }

    #[test]
    fn the_exit_only_starts_in_the_last_300ms() {
        let before = text_animation_state(Some("fade"), LONG - TEXT_EXIT_DURATION_MS, LONG);
        assert_eq!(before, TextAnimationState::IDLE);
        let during = text_animation_state(Some("fade"), LONG - 100.0, LONG);
        assert!(during.opacity > 0.0 && during.opacity < 1.0, "opacité {}", during.opacity);
    }

    #[test]
    fn a_short_region_splits_its_time_between_entrance_and_exit() {
        // 500 ms < 700 + 300 : entrée 350 ms, sortie 150 ms, texte plein à la jonction.
        // Avant, la région s'arrêtait aux 5/7 de l'entrée : jamais pleinement visible.
        let region = 500.0;
        let at_join = text_animation_state(Some("fade"), 350.0, region);
        assert!((at_join.opacity - 1.0).abs() < 1e-3, "opacité {}", at_join.opacity);
        let rising = text_animation_state(Some("fade"), 175.0, region);
        let falling = text_animation_state(Some("fade"), 425.0, region);
        assert!((rising.opacity - falling.opacity).abs() < 1e-3, "{rising:?} / {falling:?}");
        assert_eq!(text_animation_state(Some("fade"), region, region).opacity, 0.0);
    }

    #[test]
    fn pulse_has_no_exit() {
        let s = text_animation_state(Some("pulse"), LONG - 10.0, LONG);
        assert_eq!(s, TextAnimationState::IDLE);
    }

    #[test]
    fn a_short_region_does_not_speed_up_pulse() {
        // Sans sortie, rien à partager : dans 500 ms, le pulse culmine toujours à 350 ms
        // (mi-course de ses 700 ms) au lieu de s'achever là.
        let mid = text_animation_state(Some("pulse"), TEXT_ANIMATION_DURATION_MS * 0.5, 500.0);
        assert!((mid.scale - 1.06).abs() < 1e-3, "échelle {}", mid.scale);
    }

    #[test]
    fn an_empty_region_does_not_divide_by_zero() {
        assert!(text_animation_state(Some("fade"), 0.0, 0.0).opacity.is_finite());
    }

    // --- A subtitle's own lengths: the entrance and exit of `fade`, with no new curve. ---

    /// 8 frames at 30 fps, and 75% of that: what a look's `ease` subtitle asks for.
    const SUBTITLE_IN: f32 = 266.7;
    const SUBTITLE_OUT: f32 = 200.0;

    fn timed_opacity(at: f32, region: f32, enter: Option<f32>, exit: Option<f32>) -> f32 {
        text_animation_timed(Some("fade"), at, region, enter, exit).opacity
    }

    #[test]
    fn a_timed_fade_never_overshoots() {
        let mut before = 0.0f32;
        for ms in 0..=267 {
            let state = text_animation_timed(
                Some("fade"),
                ms as f32,
                LONG,
                Some(SUBTITLE_IN),
                Some(SUBTITLE_OUT),
            );
            assert!(
                (0.0..=1.0).contains(&state.opacity),
                "at {ms} ms: opacity {} is outside 0..1",
                state.opacity
            );
            assert!(state.opacity >= before, "at {ms} ms: the opacity falls ({before} -> {})", state.opacity);
            before = state.opacity;
            // No scale and no move: nothing that could overshoot.
            assert_eq!(state.scale, 1.0, "at {ms} ms");
            assert_eq!(state.translate_x, 0.0, "at {ms} ms");
            assert_eq!(state.translate_y, 0.0, "at {ms} ms");
        }
        assert_eq!(timed_opacity(0.0, LONG, Some(SUBTITLE_IN), Some(SUBTITLE_OUT)), 0.0);
        let at_end = timed_opacity(SUBTITLE_IN, LONG, Some(SUBTITLE_IN), Some(SUBTITLE_OUT));
        assert!((at_end - 1.0).abs() < 1e-3, "opacity {at_end}");
    }

    #[test]
    fn a_timed_fade_leaves_in_three_quarters_of_the_time() {
        let enter = Some(SUBTITLE_IN);
        let exit = Some(SUBTITLE_OUT);
        // 200 / 266.7: the exit takes three quarters of the entrance.
        assert!((SUBTITLE_OUT / SUBTITLE_IN - 0.75).abs() < 1e-3);
        let at_start_of_exit = timed_opacity(LONG - SUBTITLE_OUT, LONG, enter, exit);
        assert!((at_start_of_exit - 1.0).abs() < 1e-3, "opacity {at_start_of_exit}");
        assert_eq!(timed_opacity(LONG, LONG, enter, exit), 0.0);
        let mut before = 1.0f32;
        for ms in (LONG - SUBTITLE_OUT) as i32..=LONG as i32 {
            let opacity = timed_opacity(ms as f32, LONG, enter, exit);
            assert!((0.0..=1.0).contains(&opacity), "at {ms} ms: opacity {opacity}");
            assert!(opacity <= before + 1e-6, "at {ms} ms: the opacity rises ({before} -> {opacity})");
            before = opacity;
        }
    }

    #[test]
    fn zero_lengths_mean_no_motion_at_that_end() {
        // No exit: the text is whole to the last millisecond.
        assert_eq!(timed_opacity(LONG, LONG, Some(SUBTITLE_IN), Some(0.0)), 1.0);
        assert_eq!(timed_opacity(LONG - 1.0, LONG, Some(SUBTITLE_IN), Some(0.0)), 1.0);
        // No entrance: it is whole from the first, and still leaves.
        assert_eq!(timed_opacity(0.0, LONG, Some(0.0), Some(SUBTITLE_OUT)), 1.0);
        assert_eq!(timed_opacity(LONG, LONG, Some(0.0), Some(SUBTITLE_OUT)), 0.0);
        // Neither: a hard cut at both ends.
        for at in [0.0, 1.0, 5000.0, LONG - 1.0, LONG] {
            assert_eq!(timed_opacity(at, LONG, Some(0.0), Some(0.0)), 1.0, "at {at} ms");
        }
        // An empty region too: no division by zero.
        assert_eq!(timed_opacity(0.0, 0.0, Some(0.0), Some(0.0)), 1.0);
    }

    #[test]
    fn a_short_region_shares_its_time() {
        // Half of the 466.7 ms together: each length comes down to its half.
        let region = 233.35;
        let enter = Some(SUBTITLE_IN);
        let exit = Some(SUBTITLE_OUT);
        let at_join = timed_opacity(133.35, region, enter, exit);
        assert!((at_join - 1.0).abs() < 1e-3, "opacity {at_join}");
        // Halfway in and halfway out the progress is the same: the two ramps are mirrors.
        let rising = timed_opacity(133.35 * 0.5, region, enter, exit);
        let falling = timed_opacity(133.35 + 100.0 * 0.5, region, enter, exit);
        assert!(rising > 0.0 && rising < 1.0, "opacity {rising}");
        assert!((rising - falling).abs() < 1e-3, "{rising} / {falling}");
        // It leaves from the join, not before, and does not rise again.
        assert!(timed_opacity(150.0, region, enter, exit) < 1.0);
        assert_eq!(timed_opacity(region, region, enter, exit), 0.0);
    }

    #[test]
    fn no_lengths_is_the_old_fade() {
        // The old curve, worked out here by hand: with no lengths the function must not only
        // match `text_animation_state`, it must stay the old `fade`.
        let old_fade = |at: f32| {
            let enter = (at / TEXT_ANIMATION_DURATION_MS).clamp(0.0, 1.0);
            let exit = ((LONG - at) / TEXT_EXIT_DURATION_MS).clamp(0.0, 1.0);
            1.0 - (1.0 - enter.min(exit)).powi(3)
        };
        for at in [0.0, 100.0, 350.0, 700.0, 5000.0, 9800.0] {
            let timed = text_animation_timed(Some("fade"), at, LONG, None, None);
            assert_eq!(timed, text_animation_state(Some("fade"), at, LONG), "at {at} ms");
            assert!((timed.opacity - old_fade(at)).abs() < 1e-5, "at {at} ms: {}", timed.opacity);
        }
        // Only one length given: the other stays today's constant.
        let only_exit = text_animation_timed(Some("fade"), 350.0, LONG, None, Some(0.0));
        assert!((only_exit.opacity - old_fade(350.0)).abs() < 1e-5, "{}", only_exit.opacity);
        // `word-pop` and `pulse` have no lengths of their own.
        for name in ["word-pop", "pulse"] {
            for at in [0.0, 70.0, 350.0, 9900.0] {
                assert_eq!(
                    text_animation_timed(Some(name), at, LONG, Some(500.0), Some(500.0)),
                    text_animation_state(Some(name), at, LONG),
                    "{name} at {at} ms"
                );
                assert_eq!(
                    text_animation_timed(Some(name), at, LONG, Some(0.0), Some(0.0)),
                    text_animation_state(Some(name), at, LONG),
                    "{name} at {at} ms"
                );
            }
        }
    }
}
