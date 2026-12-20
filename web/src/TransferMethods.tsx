import {
  MAX_TRANSFER_DETAIL,
  MAX_TRANSFER_METHODS,
  TRANSFER_METHODS,
  type TransferMethod,
  type TransferMethodId,
} from "../../shared/transfer.ts";

const infoOf = (id: TransferMethodId) => TRANSFER_METHODS.find((m) => m.id === id)!;

/** Read-only list of how to pay someone, one copy button per account. */
export function TransferMethodList({ methods, onCopy }: { methods: TransferMethod[]; onCopy: (text: string) => void }) {
  return (
    <ul className="list">
      {methods.map((t, i) => (
        <li key={i} className="transfer-info">
          <span>
            <b>
              {infoOf(t.method).icon} {infoOf(t.method).label}
            </b>
            <br />
            {t.detail}
          </span>
          <button type="button" className="small" onClick={() => onCopy(t.detail)}>
            📋 複製
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Dropdown + account rows for my own methods. Edits a draft list; the parent saves it. */
export function TransferMethodEditor({
  methods,
  onChange,
}: {
  methods: TransferMethod[];
  onChange: (methods: TransferMethod[]) => void;
}) {
  const update = (i: number, patch: Partial<TransferMethod>) =>
    onChange(methods.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  return (
    <div className="stack">
      {methods.map((t, i) => (
        <div key={i} className="method-row">
          <select value={t.method} onChange={(e) => update(i, { method: e.target.value as TransferMethodId })} aria-label="付款方式">
            {TRANSFER_METHODS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.icon} {m.label}
              </option>
            ))}
          </select>
          <input
            value={t.detail}
            maxLength={MAX_TRANSFER_DETAIL}
            onChange={(e) => update(i, { detail: e.target.value })}
            placeholder={infoOf(t.method).hint}
            aria-label={`${infoOf(t.method).label}帳號`}
          />
          <button type="button" className="ghost" onClick={() => onChange(methods.filter((_, j) => j !== i))} aria-label="移除此付款方式">
            ✕
          </button>
        </div>
      ))}
      {methods.length < MAX_TRANSFER_METHODS && (
        <button type="button" className="ghost" onClick={() => onChange([...methods, { method: "bank", detail: "" }])}>
          ➕ 新增付款方式
        </button>
      )}
    </div>
  );
}
