/* Math in an amount box: "18.40+15%" for a tip, "64/3" for your share of a
   split bill, "12.50+3.25" for two things on one receipt.

   A percent works like a calculator's: "a + 15%" is a plus 15% of a,
   "a - 10%" takes 10% off, and "a × 15%" is 15% of a. Parsed by hand (no
   eval), so anything else typed in the box is simply not math. */

type Token = number | "+" | "-" | "*" | "/" | "%" | "(" | ")";

const OPERATOR = /[+\-*/×x÷%()]/;

function tokenize(text: string): Token[] | null {
  const tokens: Token[] = [];
  const source = text.replace(/[,\s$]/g, "").replace(/[×x]/g, "*").replace(/÷/g, "/");
  for (let i = 0; i < source.length; ) {
    const number = /^(\d+\.?\d*|\.\d+)/.exec(source.slice(i));
    if (number) {
      tokens.push(Number(number[0]));
      i += number[0].length;
    } else if ("+-*/%()".includes(source[i])) {
      tokens.push(source[i] as Token);
      i += 1;
    } else {
      return null;
    }
  }
  return tokens;
}

/** The value of a sum like "18.40+15%", or null if it isn't one. */
export function evaluate(text: string): number | null {
  const parsed = tokenize(text);
  if (!parsed?.length) return null;
  const tokens: Token[] = parsed;
  let at = 0;
  const peek = () => tokens[at];

  // factor := number | "(" sum ")" | "-" factor, then an optional "%"
  function factor(): { value: number; percent: boolean } | null {
    const token = tokens[at++];
    let value: number;
    if (typeof token === "number") value = token;
    else if (token === "(") {
      const inner = sum();
      if (inner === null || tokens[at++] !== ")") return null;
      value = inner;
    } else if (token === "-") {
      const negated = factor();
      return negated && { value: -negated.value, percent: negated.percent };
    } else return null;
    if (peek() === "%") {
      at++;
      return { value: value / 100, percent: true };
    }
    return { value, percent: false };
  }

  // term := factor (("*" | "/") factor)*; "percent" when it's a lone "15%"
  function term(): { value: number; percent: boolean } | null {
    const first = factor();
    if (!first) return null;
    let { value } = first;
    let percent = first.percent;
    while (peek() === "*" || peek() === "/") {
      const op = tokens[at++];
      const next = factor();
      if (!next || (op === "/" && next.value === 0)) return null;
      value = op === "*" ? value * next.value : value / next.value;
      percent = false;
    }
    return { value, percent };
  }

  // sum := term (("+" | "-") term)*; "+ 15%" adds 15% of what's before it
  function sum(): number | null {
    const first = term();
    if (!first) return null;
    let value = first.value;
    while (peek() === "+" || peek() === "-") {
      const op = tokens[at++];
      const next = term();
      if (!next) return null;
      const amount = next.percent ? value * next.value : next.value;
      value = op === "+" ? value + amount : value - amount;
    }
    return value;
  }

  const value = sum();
  return value !== null && at === tokens.length && Number.isFinite(value) ? value : null;
}

/** Does the box hold math (rather than just a number like "1,250.00")? */
export const isMath = (text: string) => OPERATOR.test(text.trim().replace(/^-/, ""));

/** What to send for an amount box: the result if it's math ("21.16"), else what was typed. */
export function resolveAmount(text: string, decimals = 2): string {
  if (!isMath(text)) return text;
  const value = evaluate(text);
  return value === null ? text : (Math.round(value * 10 ** decimals) / 10 ** decimals).toFixed(decimals);
}
