import json
import re
from pathlib import Path

import pytest

from notebook_intelligence.math_speech import (
    latex_to_spoken,
    mark_spoken_math,
    restore_spoken_math,
    speak_math,
)

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "math-speech.json").read_text())


class TestSonoscholarParity:
    """Held to the fixture sonoscholar holds its own two converters to."""

    @pytest.mark.parametrize("case", FIXTURE["agreed"], ids=lambda c: c["latex"])
    def test_agreed_cases(self, case):
        assert latex_to_spoken(case["latex"]) == case["spoken"]

    @pytest.mark.parametrize("case", FIXTURE["divergent"], ids=lambda c: c["latex"])
    def test_divergent_cases_say_what_the_agent_says(self, case):
        assert latex_to_spoken(case["latex"]) == case["python"]


class TestStructuresInChatReplies:
    @pytest.mark.parametrize(
        "latex,spoken",
        [
            (r"\theta \qquad \omega", "theta omega"),
            (r"\|\mathbf{v}\| \le 1", "the norm of (v) less than or equal to 1"),
            (r"\left|x\right| \le 1", "the absolute value of (x) less than or equal to 1"),
            (r"n \in \mathbb{Z}", "n in the integers"),
            (r"\theta^* = 0", "theta star equals 0"),
            (r"M^\top B", "M transpose B"),
            (r"\dot\theta + \hat x", "theta dot plus x hat"),
            (r"a_i + a^2", "ay sub i plus ay squared"),
            (r"a + b", "ay plus b"),
            (r"f(x) \implies g", "f of (x) implies g"),
            (r"P(X \mid Y)", "P(X given Y)"),
            (r"\{x \mid x > 0\}", "the set of x such that x > 0"),
            (r"n \mid m", "n divides m"),
        ],
    )
    def test_commands(self, latex, spoken):
        assert speak_math(latex) == spoken

    def test_a_conditional_expectation_says_given(self):
        assert "X given script F" in speak_math(r"\mathbb{E}[X \mid \mathcal{F}]")

    def test_cases_say_each_row_and_its_condition(self):
        tex = r"\begin{cases} x & \text{if } x > 0 \\ -x & \text{otherwise} \end{cases}"
        assert speak_math(tex) == "cases: x, if x > 0. minus x, otherwise."

    def test_aligned_rows_drop_the_alignment_marks_and_keep_their_order(self):
        tex = r"\begin{aligned} x_1 &= L_1, \\ x_2 &= L_2, \end{aligned}"
        assert speak_math(tex) == "x sub 1 equals L sub 1. x sub 2 equals L sub 2."

    def test_a_row_break_with_a_length_is_not_spoken(self):
        assert speak_math(r"\begin{cases} a \\[6pt] b \end{cases}") == "cases: ay. b."

    def test_matrix_rows_are_separated_from_their_cells(self):
        tex = r"\begin{bmatrix} 1 & 2 \\ 3 & 4 \end{bmatrix}"
        assert speak_math(tex) == "the matrix with rows 1, 2; 3, 4;"

    def test_nothing_is_left_that_a_voice_would_spell_out(self):
        tex = r"\begin{aligned} a &= \frac{\partial \mathbf{u}}{\partial t} \\[2pt] &\le \|\mathbf{u}\| \end{aligned}"
        spoken = speak_math(tex)
        assert not re.search(r"[\\&{}]|\[2pt\]|\bbegin\b|\bend\b", spoken)


class TestMathInProse:
    def spoken(self, markdown):
        marked, spoken = mark_spoken_math(markdown)
        return restore_spoken_math(marked, spoken)

    def test_inline_and_display_maths_are_spoken(self):
        assert self.spoken("so $x_1$ and \\(y^2\\)").split() == "so x sub 1 and y squared".split()
        assert self.spoken("a\n$$x = 1$$\nb").split() == "a x equals 1 b".split()
        assert self.spoken("a \\[x\\] b").split() == "a x b".split()

    def test_punctuation_after_a_formula_is_not_pushed_away_from_it(self):
        assert self.spoken("when $x_1$, then $y$.").split() == "when x sub 1, then y.".split()
        assert " ," not in self.spoken("when $x_1$, then") and " ." not in self.spoken("is $y$.")

    def test_display_maths_gets_its_own_line(self):
        lines = [line for line in self.spoken("a\n$$x = 1$$\nb").splitlines() if line.strip()]
        assert [line.strip() for line in lines] == ["a", "x equals 1", "b"]

    @pytest.mark.parametrize(
        "text",
        [
            "It costs $5 and $6 today",
            "between $5 and $10",
            "US$0.20 per query, compared with US$0.38",
            "an unclosed $ sign",
            "price in `$HOME` stays",
        ],
    )
    def test_prices_and_code_are_left_alone(self, text):
        assert self.spoken(text) == text

    def test_maths_that_starts_with_a_digit_is_still_maths(self):
        assert "to the power of" in self.spoken("so $2^n$ steps")

    def test_an_escaped_dollar_is_a_dollar(self):
        assert self.spoken("pay \\$5 for $n$").split() == "pay $5 for n".split()

    def test_the_stand_in_survives_prose_rules_but_is_not_spoken(self):
        marked, _ = mark_spoken_math("a $x_1$ b")
        assert "x_1" not in marked and "" in marked
