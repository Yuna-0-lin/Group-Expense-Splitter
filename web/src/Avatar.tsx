import { type CSSProperties, useState } from "react";
import type { Member } from "../../shared/types.ts";

export const PRESET_EMOJIS = [
  "🐶", "🐱", "🐭", "🐹", "🐰", "🦊", "🐻", "🐼", "🐨", "🐯", "🦁", "🐮",
  "🐷", "🐸", "🐵", "🐔", "🐧", "🐦", "🦉", "🦄", "🐝", "🐢", "🐙", "🐳",
  "🍎", "🍊", "🍉", "🍓", "🍔", "🍕", "🍜", "🧋", "⚽", "🎸", "🌸", "🌈",
];

/** Members without a chosen picture get a stable default, so the same person looks the same everywhere. */
export const emojiOf = (m: Pick<Member, "id" | "emoji">) => m.emoji ?? PRESET_EMOJIS[m.id % PRESET_EMOJIS.length]!;

const TINTS = [
  ["#fee2e2", "#dc2626"],
  ["#ffedd5", "#ea580c"],
  ["#fef9c3", "#ca8a04"],
  ["#dcfce7", "#16a34a"],
  ["#ccfbf1", "#0d9488"],
  ["#e0f2fe", "#0284c7"],
  ["#dbeafe", "#2563eb"],
  ["#ede9fe", "#7c3aed"],
  ["#fce7f3", "#db2777"],
  ["#ecfccb", "#65a30d"],
] as const;

/** Each person gets one stable colour, exposed as CSS variables for `.person-block`. */
export function tintOf(m: Pick<Member, "id">): CSSProperties {
  const [bg, fg] = TINTS[m.id % TINTS.length]!;
  return { "--tint-bg": bg, "--tint": fg } as CSSProperties;
}

export function Avatar({ member }: { member: Pick<Member, "id" | "emoji"> }) {
  return (
    <span className="avatar" aria-hidden="true">
      {emojiOf(member)}
    </span>
  );
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Bottom sheet to choose a profile picture: presets, or type/paste any single emoji. */
export function EmojiPicker({
  current,
  onPick,
  onClose,
}: {
  current: string | null;
  onPick: (emoji: string | null) => void;
  onClose: () => void;
}) {
  const [custom, setCustom] = useState("");
  const typed = [...graphemes.segment(custom.trim())].map((s) => s.segment);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet stack" onClick={(e) => e.stopPropagation()}>
        <header className="row">
          <h2>🖼️ 選擇頭像</h2>
          <button type="button" className="ghost" onClick={onClose} aria-label="關閉">
            ✕
          </button>
        </header>
        <div className="emoji-grid">
          {PRESET_EMOJIS.map((e) => (
            <button type="button" key={e} className={`emoji-cell ${e === current ? "on" : ""}`} onClick={() => onPick(e)}>
              {e}
            </button>
          ))}
        </div>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.length === 1) onPick(typed[0]!);
          }}
        >
          <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="或貼上任何一個 emoji" aria-label="自訂 emoji" />
          <button className="small" disabled={typed.length !== 1}>
            使用
          </button>
        </form>
        {current && (
          <button type="button" className="ghost" onClick={() => onPick(null)}>
            ↩️ 恢復預設頭像
          </button>
        )}
      </div>
    </div>
  );
}
