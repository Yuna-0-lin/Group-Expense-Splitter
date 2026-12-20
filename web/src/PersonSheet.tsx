import { categoryOf } from "../../shared/categories.ts";
import { formatCents, memberLedger } from "../../shared/money.ts";
import type { Expense, GroupSnapshot, Member } from "../../shared/types.ts";
import { Avatar, tintOf } from "./Avatar.tsx";

const signed = (cents: number) => `${cents > 0 ? "+" : cents < 0 ? "−" : ""}${formatCents(Math.abs(cents))}`;
const when = (iso: string) =>
  new Date(iso).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

interface Props {
  member: Member;
  group: GroupSnapshot;
  onClose: () => void;
  onOpenExpense: (expense: Expense) => void;
}

/** One person's cash-flow record: every expense and payment that touched them, newest first, with a running balance. */
export function PersonSheet({ member, group, onClose, onOpenExpense }: Props) {
  const net = group.balances.find((b) => b.memberId === member.id)?.netCents ?? 0;
  const lines = memberLedger(member.id, group.expenses).reverse();
  const byId = new Map(group.expenses.map((e) => [e.id, e]));
  const paid = lines.reduce((a, l) => a + l.paidCents, 0);
  const owed = lines.reduce((a, l) => a + l.owedCents, 0);

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet stack person-block person-sheet" style={tintOf(member)} onClick={(e) => e.stopPropagation()}>
        <header className="row">
          <h2>
            <Avatar member={member} />
            {member.name}
          </h2>
          <button type="button" className="ghost" onClick={onClose} aria-label="關閉">
            ✕
          </button>
        </header>

        <div>
          <p className={`pool-balance ${net > 0 ? "pos" : net < 0 ? "neg" : ""}`}>
            {net === 0 ? "✅ 已結清" : `${net > 0 ? "💰 可收回" : "💸 應付"} ${formatCents(Math.abs(net))}`}
          </p>
          <p className="muted pool-meta">
            <span>已先付 {formatCents(paid)}</span>
            <span>應分攤 {formatCents(owed)}</span>
          </p>
        </div>

        <h3>🧾 金流記錄</h3>
        {lines.length === 0 ? (
          <p className="muted">尚無記錄。</p>
        ) : (
          <ul className="list ledger">
            {lines.map((l) => (
              <li key={l.expenseId}>
                <button className="expense" onClick={() => onOpenExpense(byId.get(l.expenseId)!)}>
                  <span>
                    <span className={l.isPayment ? "payment" : ""}>
                      {byId.get(l.expenseId)?.category && `${categoryOf(byId.get(l.expenseId)!.category!).icon} `}
                      {l.description}
                    </span>
                    <small className="muted">
                      {when(l.createdAt)}
                      {l.paidCents > 0 && ` · 先付 ${formatCents(l.paidCents)}`}
                      {l.owedCents > 0 && ` · 分攤 ${formatCents(l.owedCents)}`}
                    </small>
                  </span>
                  <span className="ledger-amount">
                    <span className={l.deltaCents > 0 ? "pos" : l.deltaCents < 0 ? "neg" : "muted"}>
                      {signed(l.deltaCents)}
                    </span>
                    <small className="muted">餘額 {formatCents(l.runningCents)}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
