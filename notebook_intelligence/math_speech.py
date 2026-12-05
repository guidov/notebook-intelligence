"""Spoken maths for the chat read-aloud.

``latex_to_spoken`` is copied verbatim from sonoscholar's voice agent
(``livekit-agent/agent_utils.py``, commit 2efccef2). Keep that function unedited so a
newer copy can replace it. It reads cases, aligned blocks, matrices, norms,
``\\mid`` and the rest itself, so ``speak_math`` only tidies its punctuation.
``tests/fixtures/math-speech.json`` is a copy of sonoscholar's
``fixtures/math-speech.json``, and ``tests/test_math_speech.py`` holds the
function to its cases, so refreshing both files shows what changed upstream.
"""

import re


def latex_to_spoken(text: str) -> str:
    """Convert LaTeX commands to speakable English for smoother TTS."""
    # Environments and commands that a flat run of replacements would read as
    # "begin cases" or leave unsaid. Mirrors speakStructures in lib/latexToSpeech.ts.
    row_break = r"\\\\(?:\s*\[[^\]]*\])?"

    def environment(match):
        kind = match.group(1)
        rows = [row.strip().rstrip(",;.").strip() for row in re.split(row_break, match.group(2)) if row.strip()]
        if kind.endswith("matrix") or kind == "array":
            cells = "; ".join(", ".join(cell.strip() for cell in row.split("&")) for row in rows)
            return f" the matrix with rows {cells}; "
        # cases pairs each value with its condition; the columns of an aligned
        # block only line up its relations, which a voice does not need.
        joiner = ", " if kind == "cases" else " "
        body = ". ".join(joiner.join(cell.strip() for cell in row.split("&")) for row in rows)
        return f" cases: {body}. " if kind == "cases" else f" {body}. "

    text = re.sub(
        r"\\begin\{(cases|aligned|alignedat|align\*?|split|gathered|gather\*?|array|[pbBvV]?matrix)\}(?:\{[^{}]*\})?([\s\S]*?)\\end\{\1\}",
        environment, text)
    text = re.sub(r"\\(?:qquad|quad|hfill|hspace\*?\{[^{}]*\}|displaystyle|textstyle)(?![A-Za-z])", " ", text)
    # A row break outside an environment is read as a comma, as build-narration does.
    text = re.sub(row_break, ", ", text).replace("&", " ")
    text = re.sub(r"\\left\s*\|", "|", text)
    text = re.sub(r"\\right\s*\|", "|", text)
    text = re.sub(r"\\(?:left|right)\s*\.", " ", text)
    text = re.sub(r"\\\|(.+?)\\\|", r" the norm of (\1) ", text)
    # \mid is "given" inside a probability or expectation, "such that" in
    # set-builder notation, and divisibility anywhere else.
    text = re.sub(
        r"((?:\\Pr|\\mathbb\{[EP]\}|\\(?:operatorname|mathrm)\{(?:Var|Cov)\}|\b(?:Var|Cov|[PpEe]))\s*[(\[][^()\[\]]*?)\\mid(?![A-Za-z])",
        r"\1 given ", text)
    text = re.sub(r"\\\{([^{}]*?)\\mid(?![A-Za-z])([^{}]*?)\\\}", r" the set of \1 such that \2 ", text)
    text = re.sub(r"\\mid(?![A-Za-z])", " divides ", text)
    # \dot\theta is \dot{\theta}; only the braced form is read as "theta dot".
    text = re.sub(r"\\(ddot|dot|hat|tilde|bar|vec)\s*(\\[A-Za-z]+|[A-Za-z])", r"\\\1{\2}", text)
    text = re.sub(r"\^\s*\{?\s*(?:\*|\\ast)\s*\}?", " star ", text)
    text = re.sub(r"\^\s*\{?\s*\\(?:top|intercal)\s*\}?", " transpose ", text)
    text = re.sub(r"\\implies(?![A-Za-z])", " implies ", text)
    text = re.sub(r"\\iff(?![A-Za-z])", " if and only if ", text)
    for symbol, words in (("R", "the reals"), ("N", "the naturals"), ("Z", "the integers"),
                          ("Q", "the rationals"), ("C", "the complex numbers")):
        text = text.replace("\\mathbb{" + symbol + "}", f" {words} ")
    # A voice reads a lone "a" as the article, so it says the letter "ay"; the
    # rewrite below only sees a standalone a, so one before a subscript or power
    # is rewritten here.
    text = re.sub(r"(?<![A-Za-z\\])a(?=\s*[_^])", "ay", text)
    replacements = {
        r"=": " equals ", r"\+": " plus ", r"-": " minus ",
        r"\bA\b": " ay ", r"\ba\b": " ay ",
        r"\\alpha\b": " alpha ", r"\\beta\b": " beta ", r"\\gamma\b": " gamma ", r"\\delta\b": " delta ",
        r"\\theta\b": " theta ", r"\\pi\b": " pi ", r"\\sigma\b": " sigma ", r"\\lambda\b": " lambda ",
        r"\\mu\b": " mu ", r"\\nu\b": " nu ", r"\\xi\b": " xi ", r"\\rho\b": " rho ",
        r"\\omega\b": " omega ", r"\\infty\b": " infinity ", r"\\approx\b": " approximately ",
        r"\\sim\b": " resembles ", r"\\equiv\b": " is equivalent to ", r"\\propto\b": " is proportional to ",
        r"\\leq\b": " less than or equal to ", r"\\geq\b": " greater than or equal to ",
        r"\\pm\b": " plus or minus ", r"\\mp\b": " minus or plus ", r"\\times\b": " times ",
        r"\\cdot\b": " times ", r"\\div\b": " divided by ", r"\\cap\b": " intersection ",
        r"\\cup\b": " union ", r"\\in\b": " in ", r"\\notin\b": " not in ",
        r"\\rightarrow\b": " approaches ", r"\\Rightarrow\b": " implies ",
        r"\\leftarrow\b": " comes from ", r"\\to\b": " approaches ",
        r"\\sum": " sum ", r"\\prod": " product ", r"\\int": " integral ",
        r"\\partial": " partial ", r"\\nabla": " del ",
        r"\^2": " squared ", r"\^3": " cubed ", r"\\left\(": " ", r"\\right\)": " ",
        r"\\left\[": " ", r"\\right\]": " ", r"\\left\\{": " ", r"\\right\\}": " ",
        r"\\": " ", r"\{": " ", r"\}": " ",
    }
    # Primes, before the power rule reads ^{\prime} as an empty power: a voice
    # says nothing for an apostrophe, so K' was heard as K. Mirrors
    # lib/latexToSpeech.ts; fixtures/math-speech.json holds both to it.
    # Chemical formulas, spelled so a voice cannot read CO as "co": CO_2 is
    # "C O 2". Outside a reaction only a counted run of two or more element
    # symbols counts (a lone H_2 is as often a variable); in a reaction every
    # element run does, and the arrow "gives". Mirrors lib/chemistry-speech.ts.
    elements = set((
        "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr "
        "Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb "
        "Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr "
        "Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og").split())
    reaction = re.search(r"\\(?:long)?rightarrow|\\(?:right|left)leftharpoons", text) is not None
    found = []

    def formula(m):
        run = m.group(0)
        parts, count, counted = [], 0, False
        for symbol, braced, bare in re.findall(r"([A-Z][a-z]?)(?:_\{(\d+)\}|_(\d+))?", run):
            if symbol not in elements:
                return run
            parts.append(" ".join(symbol.upper()))
            count += 1
            if braced or bare:
                parts.append(braced or bare)
                counted = True
        if not (reaction or (count >= 2 and counted)):
            return run
        found.append(run)
        return " " + " ".join(parts) + " "

    text = re.sub(r"(?<![A-Za-z\\])(?:[A-Z][a-z]?(?:_\{\d+\}|_\d+)?)+(?![a-z])", formula, text)
    if reaction and found:
        text = re.sub(r"\\(?:long)?rightarrow", " gives ", text)
    text = re.sub(r"\\(?:right|left)leftharpoons", " is in equilibrium with ", text)
    # Degrees and SI units, after a number only; units only when set upright
    # (\mathrm, \text), since a bare m after a number is a variable.
    gap = r"\s*(?:\\[,;:! ]|~)?\s*"
    text = re.sub(
        rf"(\d){gap}(?:\^\s*\{{\s*\\circ\s*\}}|\^\s*\\circ|°|\\degree)\s*(?:\\(?:mathrm|text)\{{\s*([CF])\s*\}}|([CF])(?![A-Za-z]))?",
        lambda m: f"{m.group(1)} degrees" + {"C": " Celsius", "F": " Fahrenheit"}.get(m.group(2) or m.group(3) or "", "") + " ",
        text,
    )
    prefixes = {"k": "kilo", "M": "mega", "G": "giga", "c": "centi", "m": "milli", "n": "nano", "p": "pico"}
    units = {"m": "metre", "g": "gram", "s": "second", "Hz": "hertz", "K": "kelvin", "W": "watt", "J": "joule",
             "Pa": "pascal", "L": "litre", "V": "volt", "A": "ampere", "N": "newton"}

    def unit(m):
        prefix = "micro" if (m.group(2) or m.group(3)) else prefixes.get(m.group(4) or "", "")
        name = units[m.group(5)]
        plural = m.group(1) != "1" and name not in ("hertz", "kelvin")
        return f"{m.group(1)} {prefix}{name}{'s' if plural else ''} "

    text = re.sub(
        rf"(\d+(?:\.\d+)?){gap}(\\mu\s*|μ)?\\(?:mathrm|text)\{{\s*(\\mu\s*|μ)?([kMGcmnp])?(Hz|Pa|m|g|s|K|W|J|L|V|A|N)\s*\}}",
        unit,
        text,
    )
    # ½ is "one half"; a root is named by its index; trigonometric functions
    # and therefore/because are said as words (a voice reads "sin" as the word).
    numbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]
    denominators = {"2": ("half", "halves"), "3": ("third", "thirds"), "4": ("quarter", "quarters"),
                    "5": ("fifth", "fifths"), "6": ("sixth", "sixths"), "7": ("seventh", "sevenths"),
                    "8": ("eighth", "eighths"), "9": ("ninth", "ninths"), "10": ("tenth", "tenths")}

    def fraction(m):
        count, names = int(m.group(1)), denominators.get(m.group(2))
        if not names or not 1 <= count <= 9:
            return f" {m.group(1)} over {m.group(2)} "
        return f" {numbers[count]} {names[0 if count == 1 else 1]} "

    text = re.sub(r"\\[dt]?frac\{(\d+)\}\{(\d+)\}", fraction, text)
    text = re.sub(r"\\[dt]frac", r"\\frac", text)
    roots = {"2": "square", "3": "cube", "4": "fourth", "5": "fifth", "6": "sixth", "7": "seventh",
             "8": "eighth", "9": "ninth", "10": "tenth"}
    text = re.sub(r"\\sqrt\[([^\]]+)\]\{([^{}]+)\}",
                  lambda m: f" {roots.get(m.group(1).strip(), m.group(1).strip() + 'th')} root of {m.group(2)} ", text)
    for command, word in (("arcsin", "arc sine"), ("arccos", "arc cosine"), ("arctan", "arc tangent"),
                          ("sinh", "hyperbolic sine"), ("cosh", "hyperbolic cosine"), ("tanh", "hyperbolic tangent"),
                          ("sin", "sine"), ("cos", "cosine"), ("tan", "tangent"),
                          ("sec", "secant"), ("csc", "cosecant"), ("cot", "cotangent"),
                          ("therefore", "therefore"), ("because", "because")):
        text = re.sub(rf"\\{command}\b", f" {word} ", text)
    text = text.replace("∴", " therefore ").replace("∵", " because ")
    # Limits of an integral, sum or product: "integral from a to b of", not
    # "integral sub a to the power of b".
    limit = r"(\{[^{}]+\}|\\[A-Za-z]+|\w)"
    unbrace = lambda bound: re.sub(r"^\{|\}$", "", bound)
    text = re.sub(rf"\\(int|sum|prod)\s*_{limit}\s*\^{limit}",
                  lambda m: f" \\{m.group(1)} from {unbrace(m.group(2))} to {unbrace(m.group(3))} of ", text)
    text = re.sub(rf"\\(int|sum|prod)\s*_{limit}", lambda m: f" \\{m.group(1)} over {unbrace(m.group(2))} of ", text)
    # 1{y <= z} is an indicator; any other escaped brace is a set's, read as a bracket.
    text = re.sub(r"(?:\\math(?:bb|bf|ds)\{1\}|\b1)\s*\\\{", " the indicator of (", text)
    text = text.replace("\\{", "(").replace("\\}", ")")
    text = re.sub(r"\\mathcal\{([^{}]+)\}", r" script \1 ", text)
    # Font commands expose their contents, as in lib/latexToSpeech.ts.
    text = re.sub(r"\\(?:text|mathrm|mathbf|mathit|mathbb|operatorname)\{([^{}]+)\}", r"\1", text)
    text = re.sub(r"\\le\b", " less than or equal to ", text)
    text = re.sub(r"\\ge\b", " greater than or equal to ", text)
    text = re.sub(r"\\ne\b", " not equal to ", text)
    s = re.sub(r"\^\{((?:\s*\\prime)+)\s*\}", lambda m: "′" * m.group(1).count("\\prime"), text)
    s = re.sub(r"\^\\prime|\\prime", "′", s).replace("'", "′").replace("″", "′′")
    s = s.replace("′" * 3, " triple prime ").replace("′" * 2, " double prime ").replace("′", " prime ")
    s = re.sub(r" prime (?=[,;.])", " prime", s)
    # A rule only matches a group with no braces inside it, so a power inside a
    # fraction is reached once what is inside it has been spoken: repeat to a
    # fixed point. Mirrors the loop in lib/latexToSpeech.ts.
    braced = (
        (r"\\frac\{([^{}]+)\}\{([^{}]+)\}", r" \1 over \2 "),
        (r"\\sqrt\{([^{}]+)\}", r" square root of \1 "),
        (r"\\ddot\{([^{}]+)\}", r" \1 double dot "), (r"\\dot\{([^{}]+)\}", r" \1 dot "),
        (r"\\hat\{([^{}]+)\}", r" \1 hat "), (r"\\tilde\{([^{}]+)\}", r" \1 tilde "),
        (r"\\bar\{([^{}]+)\}", r" \1 bar "), (r"\\vec\{([^{}]+)\}", r" vector \1 "),
        (r"\^\{2\}", " squared "), (r"\^\{3\}", " cubed "), (r"\^\{-1\}", " inverse "),
        (r"\^\{([^{}]+)\}", r" to the power of \1 "), (r"_\{([^{}]+)\}", r" sub \1 "),
    )
    previous = None
    while previous != s:
        previous = s
        for pattern, repl in braced:
            s = re.sub(pattern, repl, s)
    # Thin and negative spaces (\, \; \: \!) are typesetting, not words.
    s = re.sub(r"\\[,;:!]", " ", s)
    for pattern, repl in replacements.items():
        s = re.sub(pattern, repl, s)
    s = s.replace("_", " sub ").replace("^", " to the power of ")
    # "f(x)" is "f of x", but a(b + c) is a product: "of" only after f, g, h, a
    # Greek letter, a letter (accented or not) whose bracket holds a single
    # variable or a list, or a named function. "ay" is the letter a, already
    # rewritten above. Mirrors speakFunctionApplication in lib/latexToSpeech.ts.
    greek = "alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lambda|mu|nu|xi|pi|rho|sigma|tau|upsilon|phi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega"
    primed = r"(?: (?:double |triple )?prime)?"
    decoration = r"(?: (?:bar|hat|tilde|double dot|dot|(?:double |triple )?prime))*"
    one_variable = rf"(?=\s*(?:ay|[A-Za-z]|{greek}){decoration}(?: sub [A-Za-z0-9]+)?\s*\))"
    s = re.sub(rf"\b([fghFGH]|{greek})({primed})\s*\(", r"\1\2 of (", s)
    holds_list = r"(?=(?:[^()]|\([^()]*\))*,)"
    s = re.sub(r"\|((?:[^|()]|\([^()]*\))+)\|", r" the absolute value of (\1) ", s)
    s = re.sub(rf"\b(sub [A-Za-z0-9]+)\s*\((?:{holds_list}|{one_variable})", r"\1 of (", s)
    s = re.sub(rf"(?<!sub )\b(ay|[A-Za-z])({decoration})\s*\({one_variable}", r"\1\2 of (", s)
    s = re.sub(rf"(?<!sub )\b([A-Za-z])({decoration})\s*\({holds_list}", r"the function \1\2 of (", s)
    s = re.sub(rf"\b((?=[A-Za-z]*[A-Z])[A-Za-z]{{2,}}|[A-Za-z]{{2,}}(?=\({holds_list}))\(", r"\1 of (", s)
    s = re.sub(r"\b(sine|cosine|tangent|secant|cosecant|cotangent|log|ln|exp)\s*\(", r"\1 of (", s)
    return re.sub(r"\s+", " ", s).strip()


def speak_math(tex: str) -> str:
    """One formula's words, with punctuation set against the word before it.

    latex_to_spoken pads every replacement with spaces; a voice pauses at
    punctuation, not at the gap left before it.
    """
    return re.sub(r"\s+([,;.:])", r"\1", latex_to_spoken(tex))


# Private-use characters bracket a stand-in for each formula while the rest of
# the markdown is stripped, so rules aimed at prose (emphasis, tables, tags)
# cannot damage spoken maths. Real text never holds them.
_OPEN, _CLOSE = "\ue000", "\ue001"
_CODE_SPAN = re.compile(r"(`[^`\n]*`)")
_DISPLAY = re.compile(r"\$\$([\s\S]*?)\$\$|\\\[([\s\S]*?)\\\]")
_PAREN = re.compile(r"\\\(([\s\S]*?)\\\)")


def _is_price(text: str, opening: int, closing: int) -> bool:
    """Whether a `$` pair is money rather than maths, by Pandoc's rule.

    Mirrors isCurrencyPair in sonoscholar's lib/currency-dollars.ts: a `$`
    followed by a digit is a price unless its closing `$` has no space before
    it and no digit after it, so "$5 and $6" is money and "$2^n$" is maths.
    """
    if not text[opening + 1 : opening + 2].isdigit():
        return False
    if closing == -1:
        return True
    return text[closing - 1].isspace() or text[closing + 1 : closing + 2].isdigit()


def _next_dollar(text: str, start: int) -> int:
    i = start
    while i < len(text):
        if text[i] == "\\":
            i += 2
        elif text[i] == "$":
            return i
        else:
            i += 1
    return -1


def _mark_inline_dollars(text: str, mark) -> str:
    out, i = [], 0
    while i < len(text):
        char = text[i]
        if char == "\\" and text[i + 1 : i + 2] == "$":
            out.append("$")
            i += 2
            continue
        if char != "$":
            out.append(char)
            i += 1
            continue
        closing = _next_dollar(text, i + 1)
        tex = text[i + 1 : closing] if closing != -1 else ""
        is_math = (
            closing != -1
            and tex != ""
            and "\n" not in tex
            and not tex[0].isspace()
            and not tex[-1].isspace()
            and not _is_price(text, i, closing)
        )
        if is_math:
            out.append(mark(tex, display=False))
            i = closing + 1
        else:
            out.append("$")
            i += 1
    return "".join(out)


def mark_spoken_math(text: str) -> tuple[str, list[str]]:
    """Replace every formula in markdown with a stand-in; return it and the spoken words.

    Inline code is left alone, so `$HOME` stays a variable. Call restore_spoken_math
    once the prose has been cleaned.
    """
    spoken: list[str] = []

    def mark(tex: str, display: bool) -> str:
        spoken.append(speak_math(tex))
        stand_in = f"{_OPEN}{len(spoken) - 1}{_CLOSE}"
        # Display maths gets its own line, which is also where it is chunked.
        return f"\n{stand_in}\n" if display else f" {stand_in} "

    def convert(prose: str) -> str:
        prose = _DISPLAY.sub(lambda m: mark(m.group(1) or m.group(2), display=True), prose)
        prose = _PAREN.sub(lambda m: mark(m.group(1), display=False), prose)
        return _mark_inline_dollars(prose, mark)

    parts = _CODE_SPAN.split(text)
    marked = "".join(part if i % 2 else convert(part) for i, part in enumerate(parts))
    return marked, spoken


def restore_spoken_math(text: str, spoken: list[str]) -> str:
    # A sentence's punctuation sits against the words before it, not after the gap
    # left around the formula.
    return re.sub(
        rf"[ \t]*{_OPEN}(\d+){_CLOSE}(?:[ \t]*([,.;:!?]))?",
        lambda m: f" {spoken[int(m.group(1))]}{m.group(2) or ''} ",
        text,
    )
