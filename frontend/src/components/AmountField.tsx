import { useId, useRef, useState } from "react";
import { evaluate, isMath } from "../amountMath";
import { currencySymbol, moneyIn } from "../format";

// A phone's number keyboard has no + or %, so these sit under the box while it has focus.
const KEYS: [string, string][] = [["+", "+"], ["−", "-"], ["×", "×"], ["÷", "÷"], ["%", "%"]];

/**
 * An amount box that also does math: "18.40+15%" for a tip, "64/3" for your
 * share of a split bill. The result shows as you type; the form sends
 * resolveAmount(value) (amountMath.ts), so the server only ever sees a number.
 */
export function AmountField({
  value,
  onChange,
  currency,
  label = "Amount",
  placeholder = "0.00",
  required = false,
  autoFocus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  currency: string;
  label?: string;
  placeholder?: string;
  required?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const math = isMath(value);
  const result = math ? evaluate(value) : null;

  function press(key: string) {
    const box = input.current;
    const start = box?.selectionStart ?? value.length;
    const end = box?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + key + value.slice(end));
    requestAnimationFrame(() => box?.setSelectionRange(start + key.length, start + key.length));
  }

  return (
    <div className="field amount-field">
      <label htmlFor={id}>{label}</label>
      <div className="money-input">
        <i>{currencySymbol(currency)}</i>
        <input
          id={id}
          ref={input}
          type="text"
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={placeholder}
          required={required}
          autoFocus={autoFocus}
          autoComplete="off"
        />
      </div>
      {focused && (
        <div className="math-keys" role="group" aria-label="Math keys">
          {KEYS.map(([shown, key]) => (
            <button
              key={key}
              type="button"
              tabIndex={-1}
              aria-label={{ "+": "plus", "-": "minus", "×": "times", "÷": "divided by", "%": "percent" }[key]}
              // Keep the focus (and the phone's keyboard) in the box.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => press(key)}
            >
              {shown}
            </button>
          ))}
        </div>
      )}
      {math && (
        <span className={`hint math-result ${result === null || result <= 0 ? "math-bad" : ""}`} aria-live="polite">
          {result === null ? "Not a sum I can work out" : result <= 0 ? "Comes to zero or less" : `= ${moneyIn(Math.round(result * 100), currency)}`}
        </span>
      )}
    </div>
  );
}
