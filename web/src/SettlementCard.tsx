import { formatCents } from "../../shared/money.ts";
import type { GroupSnapshot, Member, Transfer } from "../../shared/types.ts";
import { Avatar, tintOf } from "./Avatar.tsx";
import { TransferMethodList } from "./TransferMethods.tsx";

interface Props {
  group: GroupSnapshot;
  /** The member this device is, or null when not chosen yet. */
  me: number | null;
  onView: (memberId: number) => void;
  onCopy: (text: string) => void;
}

/**
 * The conclusion of the trip: who transfers to whom, and what comes back from the cash box (公積金).
 * Leads with the viewer's own lines; everyone else's are folded away.
 */
export function SettlementCard({ group, me, onView, onCopy }: Props) {
  const member = (id: number) => group.members.find((m) => m.id === id) as Member;
  const chip = (id: number) => (
    <span className="payee" style={tintOf(member(id))}>
      <Avatar member={member(id)} />
      {member(id).name}
    </span>
  );

  const refunds = group.pool.refunds;
  const mine = me === null ? [] : group.settlements.filter((t) => t.from === me || t.to === me);
  const toPay = mine.filter((t) => t.from === me);
  const toCollect = mine.filter((t) => t.to === me);
  const myRefund = refunds.find((r) => r.memberId === me)?.amountCents ?? 0;
  const others = group.settlements.filter((t) => t.from !== me && t.to !== me);
  const othersRefunds = refunds.filter((r) => r.memberId !== me);
  const othersCount = others.length + othersRefunds.length;
  const myTotal = toCollect.reduce((a, t) => a + t.amountCents, 0) - toPay.reduce((a, t) => a + t.amountCents, 0) + myRefund;
  const myLines = mine.length + (myRefund !== 0 ? 1 : 0);
  const nothingAtAll = group.settlements.length === 0 && refunds.length === 0;

  const everyoneElse = (
    <>
      {groupByPayer(group, others).map(([from, lines]) => (
        <div key={from} className="person-block" style={tintOf(member(from))}>
          <button className="person-head" onClick={() => onView(from)} aria-label={`查看 ${member(from).name} 的金流記錄`}>
            <span>
              <Avatar member={member(from)} />
              <b>{member(from).name}</b> 要付
            </span>
            <span className="amount">{formatCents(lines.reduce((a, t) => a + t.amountCents, 0))} ›</span>
          </button>
          <ul className="list">
            {lines.map((t) => (
              <li key={t.to} className="row transfer">
                <span>付給 {chip(t.to)}</span>
                <span className="amount">{formatCents(t.amountCents)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {othersRefunds.length > 0 && (
        <div className="person-block pool-block">
          <b>🐓 公積金{othersRefunds[0]!.amountCents > 0 ? "退回" : "補繳"}</b>
          <ul className="list">
            {othersRefunds.map((r) => (
              <li key={r.memberId} className="row transfer">
                <span>{chip(r.memberId)}</span>
                <span className="amount">{formatCents(Math.abs(r.amountCents))}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );

  return (
    <section className="card">
      <h2>🤝 結算</h2>
      <p className="muted">這是旅程的最終結論：誰該轉帳給誰。請用銀行或支付 App 轉帳，這裡不記錄付款。</p>

      {me === null ? (
        <>
          <p className="warn">請先在上方選擇「我是」，就只會顯示和你有關的款項。</p>
          {nothingAtAll ? <p className="muted">🎉 大家都已結清。</p> : everyoneElse}
        </>
      ) : (
        <>
          {myLines === 0 && <p className="muted">✅ 你沒有需要轉帳的款項。</p>}

          {toPay.length > 0 && (
            <div className="my-block pay">
              <h3>💸 你要付給</h3>
              <ul className="list">
                {toPay.map((t) => (
                  <PayLine key={t.to} t={t} who={chip(t.to)} methods={member(t.to).transferMethods} onCopy={onCopy} />
                ))}
              </ul>
            </div>
          )}

          {toCollect.length > 0 && (
            <div className="my-block collect">
              <h3>👶 還錢</h3>
              <ul className="list">
                {toCollect.map((t) => (
                  <li key={t.from} className="row transfer">
                    <span>{chip(t.from)} 要付給你</span>
                    <span className="amount pos">{formatCents(t.amountCents)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {myRefund !== 0 && (
            <div className="my-block pool">
              <h3>🐓 公積金{myRefund > 0 ? "退回" : "補繳"}</h3>
              <div className="row transfer">
                <span>{myRefund > 0 ? "公積金剩下的錢，你可以取回" : "公積金花超過了，你要補"}</span>
                <span className={`amount ${myRefund > 0 ? "pos" : "neg"}`}>{formatCents(Math.abs(myRefund))}</span>
              </div>
              <p className="muted">
                {myRefund > 0 ? "由保管公積金現金的人發還給你。" : "交給保管公積金現金的人。"}公積金剩餘 {formatCents(group.pool.balanceCents)} 由所有成員平均分。
              </p>
            </div>
          )}

          {myLines > 1 && (
            <p className={`my-total ${myTotal > 0 ? "pos" : myTotal < 0 ? "neg" : "muted"}`}>
              {myTotal === 0 ? "全部算完，你不用多付也不會多收" : `全部算完，你總共${myTotal > 0 ? "收到" : "付出"} ${formatCents(Math.abs(myTotal))}`}
            </p>
          )}

          {othersCount > 0 && (
            <details className="others">
              <summary>👥 其他人的結算（{othersCount}）</summary>
              {everyoneElse}
            </details>
          )}
        </>
      )}
    </section>
  );
}

function PayLine({
  t,
  who,
  methods,
  onCopy,
}: {
  t: Transfer;
  who: React.ReactNode;
  methods: Member["transferMethods"];
  onCopy: (text: string) => void;
}) {
  return (
    <li>
      <div className="row transfer">
        <span>付給 {who}</span>
        <span className="amount neg">{formatCents(t.amountCents)}</span>
      </div>
      {methods.length > 0 ? <TransferMethodList methods={methods} onCopy={onCopy} /> : <p className="muted">對方還沒填轉帳資訊。</p>}
    </li>
  );
}

/** Settle-up lines grouped by who pays, in member order, so each person gets one colour block. */
function groupByPayer(group: GroupSnapshot, transfers: Transfer[]) {
  return group.members
    .map((m) => [m.id, transfers.filter((t) => t.from === m.id)] as const)
    .filter(([, lines]) => lines.length > 0);
}
