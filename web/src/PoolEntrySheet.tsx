import { type FormEvent, useState } from "react";
import { normalizeAmountInput } from "../../shared/money.ts";
import { api } from "./api.ts";

interface Props {
  groupId: string;
  kind: "in" | "out";
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

const TEXT = {
  in: { title: "➕ 存入公積金", note: "備註（例如：每人 1000）", submit: "存入" },
  out: { title: "➖ 公積金支出", note: "用在哪裡？（例如：路邊攤）", submit: "記錄支出" },
} as const;

/** Add one line to the shared cash box: an amount and an optional note, no members involved. */
export function PoolEntrySheet({ groupId, kind, onClose, onSaved }: Props) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.addPoolEntry(groupId, { kind, amount: normalizeAmountInput(amount), note: note.trim() });
      await onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form className="sheet stack" onSubmit={submit} onClick={(e) => e.stopPropagation()}>
        <header className="row">
          <h2>{TEXT[kind].title}</h2>
          <button type="button" className="ghost" onClick={onClose} aria-label="關閉">
            ✕
          </button>
        </header>
        <label className="amount-input">
          <span>NT$</span>
          <input
            inputMode="numeric"
            autoFocus
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-label="金額"
            required
          />
        </label>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder={TEXT[kind].note} aria-label="備註" maxLength={120} />
        {error && <p className="error">{error}</p>}
        <button className="primary" disabled={busy || !amount.trim()}>
          {TEXT[kind].submit}
        </button>
      </form>
    </div>
  );
}
