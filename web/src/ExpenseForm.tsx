import { type FormEvent, useEffect, useState } from "react";
import {
  centsToDecimal,
  formatCents,
  MoneyError,
  normalizeAmountInput,
  normalizeDecimalInput,
  parseCents,
  resolveSplit,
  type SplitInput,
} from "../../shared/money.ts";
import type { Expense, ExpenseRevision, Member, SplitMode } from "../../shared/types.ts";
import { CATEGORIES, type CategoryId, categoryOf } from "../../shared/categories.ts";
import { api, RequestError } from "./api.ts";
import { emojiOf } from "./Avatar.tsx";

interface Props {
  groupId: string;
  members: Member[];
  allMembers: Member[];
  defaultPayer: number | null;
  expense: Expense | null;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}

const ACTION_LABEL = { create: "建立", update: "更新", delete: "刪除" } as const;
const SPLIT_LABEL = { equal: "平均分攤", exact: "指定金額", percent: "百分比", shares: "按份數" } as const;

const bpToPercent = (bp: number) => (bp % 100 === 0 ? String(bp / 100) : `${Math.floor(bp / 100)}.${String(bp % 100).padStart(2, "0")}`);

export function ExpenseForm({ groupId, members, allMembers, defaultPayer, expense, onClose, onSaved }: Props) {
  const inputFor = (mode: SplitMode) =>
    Object.fromEntries(
      expense && expense.splitMode === mode
        ? expense.shares.map((s) => [
            s.memberId,
            mode === "exact" ? centsToDecimal(s.input ?? 0) : mode === "percent" ? bpToPercent(s.input ?? 0) : String(s.input ?? ""),
          ])
        : [],
    ) as Record<number, string>;

  const [amount, setAmount] = useState(expense ? centsToDecimal(expense.amountCents) : "");
  // New expenses start on 餐飲 so the common case is amount + Save. Payments and expenses from before
  // categories existed have none and keep their own text.
  const [category, setCategory] = useState<CategoryId | null>(expense ? expense.category : "food");
  const [paidBy, setPaidBy] = useState<number | null>(
    expense?.paidBy ?? (members.some((m) => m.id === defaultPayer) ? defaultPayer : (members[0]?.id ?? null)),
  );
  const [mode, setMode] = useState<SplitMode>(expense?.splitMode ?? "equal");
  const [equalIds, setEqualIds] = useState<number[]>(
    expense?.splitMode === "equal" ? expense.shares.map((s) => s.memberId) : members.map((m) => m.id),
  );
  const [exact, setExact] = useState<Record<number, string>>(() => inputFor("exact"));
  const [percent, setPercent] = useState<Record<number, string>>(() => inputFor("percent"));
  const [weights, setWeights] = useState<Record<number, string>>(() => inputFor("shares"));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<ExpenseRevision[] | null>(null);
  // A payment opens from the payment log, so show its revision log at once.
  useEffect(() => {
    if (expense?.isPayment) api.history(groupId, expense.id).then(setHistory, (err: Error) => setError(err.message));
  }, [groupId, expense]);

  const split: SplitInput =
    mode === "equal"
      ? { mode, memberIds: members.filter((m) => equalIds.includes(m.id)).map((m) => m.id) }
      : mode === "exact"
        ? {
            mode,
            shares: members
              .filter((m) => exact[m.id]?.trim())
              .map((m) => ({ memberId: m.id, amount: normalizeAmountInput(exact[m.id]!) })),
          }
        : mode === "percent"
          ? {
              mode,
              shares: members
                .filter((m) => percent[m.id]?.trim())
                .map((m) => ({ memberId: m.id, percent: normalizeDecimalInput(percent[m.id]!) })),
            }
          : {
              mode,
              shares: members
                .filter((m) => weights[m.id]?.trim())
                .map((m) => ({ memberId: m.id, weight: Number(weights[m.id]) })),
            };
  // Text inputs of the current non-equal mode ("equal" renders checkboxes instead).
  const [shareInputs, setShareInputs] =
    mode === "exact" ? ([exact, setExact] as const) : mode === "percent" ? ([percent, setPercent] as const) : ([weights, setWeights] as const);
  const normalizedAmount = normalizeAmountInput(amount);

  // Live preview with the same rounding code the server uses; the server stays authoritative.
  let totalCents: number | null = null;
  let preview: Map<number, number> | null = null;
  let previewError: string | null = null;
  try {
    totalCents = parseCents(normalizedAmount || "0");
    if (totalCents > 0) preview = new Map(resolveSplit(totalCents, split).map((s) => [s.memberId, s.amountCents]));
  } catch (err) {
    if (!(err instanceof MoneyError)) throw err;
    previewError = err.message;
  }

  const remaining = (() => {
    if (mode === "exact" && totalCents !== null) {
      let sum = 0;
      for (const m of members) {
        try {
          sum += exact[m.id]?.trim() ? parseCents(normalizeAmountInput(exact[m.id]!)) : 0;
        } catch {
          return null;
        }
      }
      return `尚餘 ${formatCents(totalCents - sum)}`;
    }
    if (mode === "percent") {
      const sum = members.reduce((a, m) => a + (Number(normalizeDecimalInput(percent[m.id] ?? "")) || 0), 0);
      return `尚餘 ${(100 - sum).toFixed(2).replace(/\.00$/, "")}%`;
    }
    return null;
  })();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (paidBy === null) return;
    setBusy(true);
    setError(null);
    const input = {
      description: category ? categoryOf(category).label : (expense?.description ?? "支出"),
      category: category ?? undefined,
      amount: normalizedAmount,
      paidBy,
      split,
    };
    try {
      if (expense) await api.updateExpense(groupId, expense.id, { ...input, version: expense.version });
      else await api.createExpense(groupId, input);
      await onSaved();
    } catch (err) {
      setError(
        err instanceof RequestError && err.status === 409
          ? "其他人已修改此支出，請關閉後重新開啟以查看最新版本。"
          : (err as Error).message,
      );
      setBusy(false);
    }
  }

  async function remove() {
    if (!expense || !confirm(`要刪除「${expense.description}」嗎？`)) return;
    setBusy(true);
    try {
      await api.deleteExpense(groupId, expense.id, expense.version);
      await onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const nameOf = (id: number) => allMembers.find((m) => m.id === id)?.name ?? "?";

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form className="sheet stack" onSubmit={submit} onClick={(e) => e.stopPropagation()}>
        <header className="row">
          <h2>{expense?.isPayment ? "🧾 付款" : expense ? "✏️ 編輯支出" : "➕ 新增支出"}</h2>
          <button type="button" className="ghost" onClick={onClose} aria-label="關閉">
            ✕
          </button>
        </header>

        <label className="amount-input">
          <span>NT$</span>
          <input
            inputMode="numeric"
            autoFocus={!expense}
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            aria-label="金額"
            required
          />
        </label>

        {expense && !expense.category && <p className="muted">{expense.description}</p>}
        {!expense?.isPayment && (
          <fieldset>
            <legend>🏷️ 類別</legend>
            <div className="category-grid">
              {CATEGORIES.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  className={`category-btn ${category === c.id ? "on" : ""}`}
                  aria-pressed={category === c.id}
                  onClick={() => setCategory(c.id)}
                >
                  <span className="category-icon">{c.icon}</span>
                  {c.label}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        <fieldset>
          <legend>💳 付款人</legend>
          <div className="chips">
            {members.map((m) => (
              <button
                type="button"
                key={m.id}
                className={`chip toggle ${paidBy === m.id ? "on" : ""}`}
                onClick={() => setPaidBy(m.id)}
              >
                {emojiOf(m)} {m.name}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend>🍰 分攤方式</legend>
          <div className="segmented" role="tablist">
            {(["equal", "exact", "percent", "shares"] as const).map((m) => (
              <button type="button" key={m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>
                {{ equal: "平均", exact: "金額", percent: "百分比", shares: "份數" }[m]}
              </button>
            ))}
          </div>

          <ul className="list split-list">
            {members.map((m) => (
              <li key={m.id} className="row">
                {mode === "equal" ? (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={equalIds.includes(m.id)}
                      onChange={(e) =>
                        setEqualIds(e.target.checked ? [...equalIds, m.id] : equalIds.filter((x) => x !== m.id))
                      }
                    />
                    {emojiOf(m)} {m.name}
                  </label>
                ) : (
                  <label className="share">
                    {emojiOf(m)} {m.name}
                    <input
                      inputMode={mode === "percent" ? "decimal" : "numeric"}
                      placeholder="0"
                      value={shareInputs[m.id] ?? ""}
                      onChange={(e) => setShareInputs({ ...shareInputs, [m.id]: e.target.value })}
                      aria-label={`${m.name} ${{ exact: "金額", percent: "百分比", shares: "份數" }[mode]}`}
                    />
                    {mode === "percent" && <span className="muted">%</span>}
                  </label>
                )}
                <span className="amount muted">{preview?.has(m.id) ? formatCents(preview.get(m.id)!) : ""}</span>
              </li>
            ))}
          </ul>
          {remaining && <p className="muted right">{remaining}</p>}
          {amount && previewError && <p className="warn">{previewError}</p>}
        </fieldset>

        {error && <p className="error">{error}</p>}

        <button className="primary" disabled={busy || paidBy === null}>
          {expense ? "💾 儲存變更" : "➕ 新增支出"}
        </button>

        {expense && (
          <div className="row">
            <button type="button" className="danger" onClick={remove} disabled={busy}>
              🗑️ 刪除
            </button>
            <button
              type="button"
              className="ghost"
              onClick={async () => setHistory(await api.history(groupId, expense.id))}
            >
              🕘 歷史記錄
            </button>
          </div>
        )}

        {history && (
          <ol className="history">
            {history.map((h) => (
              <li key={h.version}>
                <b>v{h.version}</b> {ACTION_LABEL[h.action]} · {new Date(h.createdAt).toLocaleString("zh-TW")} ·{" "}
                {formatCents(h.snapshot.amountCents)}，由 {nameOf(h.snapshot.paidBy)} 先付（{SPLIT_LABEL[h.snapshot.splitMode]}）
              </li>
            ))}
          </ol>
        )}
      </form>
    </div>
  );
}
