import { type FormEvent, useCallback, useEffect, useState } from "react";
import { centsToDecimal, formatCents, normalizeAmountInput } from "../../shared/money.ts";
import { categoryOf } from "../../shared/categories.ts";
import type { TransferMethod } from "../../shared/transfer.ts";
import type { Expense, GroupSnapshot, Transfer } from "../../shared/types.ts";
import { api } from "./api.ts";
import { Avatar, EmojiPicker, emojiOf, tintOf } from "./Avatar.tsx";
import { PersonSheet } from "./PersonSheet.tsx";
import { PoolEntrySheet } from "./PoolEntrySheet.tsx";
import { ExpenseForm } from "./ExpenseForm.tsx";
import { SettlementCard } from "./SettlementCard.tsx";
import { TransferMethodEditor } from "./TransferMethods.tsx";
import { getMe, navigate, rememberGroup, setMe } from "./local.ts";

const SPLIT_LABEL = { equal: "平均分攤", exact: "指定金額", percent: "百分比", shares: "按份數" } as const;

type Editing = { kind: "new" } | { kind: "edit"; expense: Expense } | null;

export function GroupPage({ groupId }: { groupId: string }) {
  const [group, setGroup] = useState<GroupSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [storedMe, setMeState] = useState<number | null>(() => getMe(groupId));
  const [newMember, setNewMember] = useState("");
  const [newEmoji, setNewEmoji] = useState<string | null>(null);
  // Whose picture is being chosen: a member id, or "new" for the add-member form.
  // Which shared-cash-box sheet is open: money in, money out, or none.
  const [poolSheet, setPoolSheet] = useState<"in" | "out" | null>(null);
  // Member whose cash-flow card is open.
  const [viewing, setViewing] = useState<number | null>(null);
  // Unsaved edit of my transfer methods; null means show the saved list.
  const [methodsDraft, setMethodsDraft] = useState<TransferMethod[] | null>(null);
  const [picking, setPicking] = useState<number | "new" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const g = await api.getGroup(groupId);
      setGroup(g);
      setError(null);
      rememberGroup({ id: g.id, name: g.name });
    } catch (err) {
      setError((err as Error).message);
    }
  }, [groupId]);

  // Live sync: the server pushes a "change" event whenever anyone edits this group. The stream is
  // only open while the tab is visible: browsers allow ~6 HTTP/1.1 connections per host, so
  // background tabs holding streams would eventually block requests from the foreground tab.
  useEffect(() => {
    let events: EventSource | null = null;
    const connect = () => {
      events?.close();
      events = new EventSource(`/api/groups/${groupId}/events`);
      events.addEventListener("change", () => void reload());
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        connect();
        void reload();
      } else {
        events?.close();
        events = null;
      }
    };
    void reload();
    if (document.visibilityState === "visible") connect();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      events?.close();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [groupId, reload]);

  if (!group) {
    return <main className="page">{error ? <p className="error">{error}</p> : <p className="muted">載入中…</p>}</main>;
  }

  const active = group.members.filter((m) => !m.archived);
  const { pool } = group;
  // The remembered "me" may have been removed from the group on another device.
  const me = active.some((m) => m.id === storedMe) ? storedMe : null;
  const nameOf = (id: number) => group.members.find((m) => m.id === id)?.name ?? "?";
  const memberOf = (id: number) => group.members.find((m) => m.id === id);
  const avatarOf = (id: number) => {
    const m = memberOf(id);
    return m ? <Avatar member={m} /> : null;
  };
  const expenses = group.expenses;

  // Always refetch afterwards: a failed action (409, removed member) usually means our view is stale.
  async function act(fn: () => Promise<unknown>) {
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setNotice((err as Error).message);
    }
    await reload();
  }

  async function addMember(e: FormEvent) {
    e.preventDefault();
    const name = newMember.trim();
    if (!name) return;
    await act(() => api.addMember(groupId, name, newEmoji));
    setNewMember("");
    setNewEmoji(null);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("已複製");
    } catch {
      // Clipboard only exists in secure contexts (https or localhost), not on http://<LAN-IP>.
      setNotice(`請手動複製：${text}`);
    }
  }

  async function share() {
    // share/clipboard only exist in secure contexts (https or localhost), not on http://<LAN-IP>.
    const url = location.href;
    if (navigator.share) {
      await navigator.share({ title: group!.name, url }).catch(() => {});
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setNotice("已複製連結");
    } catch {
      setNotice(`請複製此連結分享：${url}`);
    }
  }

  return (
    <main className="page with-fab">
      <header className="topbar">
        <button className="ghost" onClick={() => navigate("/")} aria-label="所有群組">
          ‹
        </button>
        <h1>{group.name}</h1>
        <button className="ghost" onClick={share}>
          🔗 分享
        </button>
      </header>

      <label className="me">
        🙋 我是
        <select
          value={me ?? ""}
          onChange={(e) => {
            const id = Number(e.target.value);
            setMe(groupId, id);
            setMeState(id);
          }}
        >
          <option value="" disabled>
            請選擇…
          </option>
          {active.map((m) => (
            <option key={m.id} value={m.id}>
              {emojiOf(m)} {m.name}
            </option>
          ))}
        </select>
      </label>

      {notice && (
        <p className="notice" role="status" onClick={() => setNotice(null)}>
          {notice}
        </p>
      )}

      <section className="card">
        <h2>🐓 公積金</h2>
        <p className={`pool-balance ${pool.balanceCents < 0 ? "neg" : pool.balanceCents < pool.inCents / 5 ? "low" : ""}`}>
          {formatCents(pool.balanceCents)}
        </p>
        <p className="muted pool-meta">
          <span>共存入 {formatCents(pool.inCents)}</span>
          <span>共支出 {formatCents(pool.outCents)}</span>
        </p>
        {pool.balanceCents < 0 && <p className="warn">公積金的支出已超過存入的金額。</p>}
        <div className="row">
          <button className="small" onClick={() => setPoolSheet("out")}>
            ➖ 支出
          </button>
          <button className="small" onClick={() => setPoolSheet("in")}>
            ➕ 存入
          </button>
        </div>
        {pool.entries.length > 0 && (
          <details className="pool-entries">
            <summary>🧾 公積金記錄（{pool.entries.length}）</summary>
            <ul className="list">
              {pool.entries.map((e) => (
                <li key={e.id} className="row">
                  <span>
                    {e.note || (e.kind === "in" ? "存入" : "支出")}
                    <small className="muted">
                      {new Date(e.createdAt).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </small>
                  </span>
                  <span className={`amount ${e.kind === "in" ? "pos" : "neg"}`}>
                    {e.kind === "in" ? "+" : "−"}
                    {formatCents(e.amountCents)}
                  </span>
                  <button
                    className="ghost"
                    aria-label="刪除此公積金記錄"
                    onClick={() => confirm(`要刪除「${e.note || (e.kind === "in" ? "存入" : "支出")} ${formatCents(e.amountCents)}」嗎？`) && act(() => api.deletePoolEntry(groupId, e.id))}
                  >
                    🗑️
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <SettlementCard group={group} me={me} onView={setViewing} onCopy={copy} />

      {/* Open until something is saved, then folded away: it is set-and-forget, and others see it in 結算. */}
      <details className="card accordion" open={(me === null ? [] : (memberOf(me)?.transferMethods ?? [])).length === 0}>
        <summary>
          <h2>💳 我的轉帳資訊</h2>
          {me !== null && (memberOf(me)?.transferMethods.length ?? 0) > 0 && (
            <span className="muted">已填 {memberOf(me)!.transferMethods.length} 組 ▾</span>
          )}
        </summary>
        <p className="muted">填好後，別人在「結算」要轉帳給你時就會看到，並且可以直接複製。</p>
        {me === null ? (
          <p className="warn">請先在上方選擇「我是」。</p>
        ) : (
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              const cleaned = (methodsDraft ?? []).map((t) => ({ ...t, detail: t.detail.trim() })).filter((t) => t.detail);
              await act(() => api.setTransferMethods(groupId, me, cleaned));
              setMethodsDraft(null);
            }}
          >
            <TransferMethodEditor methods={methodsDraft ?? memberOf(me)?.transferMethods ?? []} onChange={setMethodsDraft} />
            <button className="small" disabled={methodsDraft === null}>
              💾 儲存
            </button>
          </form>
        )}
      </details>

      <section className="card">
        <h2>📒 每人收支總覽</h2>
        <p className="muted">
          餘額 = 先付的錢 − 應分攤的錢。「可收回」代表多付、「應付」代表少付；點名字可看明細。實際要轉多少，請看上面的「結算」。
        </p>
        {group.balances.map((b) => (
            <button key={b.memberId} className="balance-row" style={tintOf(memberOf(b.memberId)!)} onClick={() => setViewing(b.memberId)}>
              <span>
                {avatarOf(b.memberId)}
                {nameOf(b.memberId)}
                {b.memberId === me && <span className="muted">（你）</span>}
              </span>
              <span className={b.netCents > 0 ? "pos" : b.netCents < 0 ? "neg" : "muted"}>
                {b.netCents > 0 ? "💰 可收回 " : b.netCents < 0 ? "💸 應付 " : ""}
                {b.netCents === 0 ? "✅ 已結清" : formatCents(Math.abs(b.netCents))} ›
              </span>
            </button>
          ))}
      </section>

      <section className="card">
        <h2>🛒 支出</h2>
        {expenses.length === 0 ? (
          <p className="muted">尚無支出，請點「新增支出」。</p>
        ) : (
          <ul className="list">
            {expenses.map((e) => (
              <li key={e.id}>
                <button className="expense" onClick={() => setEditing({ kind: "edit", expense: e })}>
                  <span>
                    <span className={e.isPayment ? "payment" : ""}>
                      {e.category && `${categoryOf(e.category).icon} `}
                      {e.description}
                    </span>
                    <small className="muted">
                      {`${emojiOf(memberOf(e.paidBy) ?? { id: 0, emoji: null })} ${nameOf(e.paidBy)} 先付 · ${SPLIT_LABEL[e.splitMode]}`}
                      {e.version > 1 && " · 已編輯"}
                    </small>
                  </span>
                  <span className="amount">{formatCents(e.amountCents)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h2>👥 成員</h2>
        <ul className="chips">
          {active.map((m) => (
            <li key={m.id} className="chip">
              <button className="avatar-btn" aria-label={`更換 ${m.name} 的頭像`} onClick={() => setPicking(m.id)}>
                {emojiOf(m)}
              </button>
              {m.name}
              <button
                className="chip-x"
                aria-label={`移除 ${m.name}`}
                onClick={() => confirm(`要移除 ${m.name} 嗎？`) && act(() => api.removeMember(groupId, m.id))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        <form className="inline" onSubmit={addMember}>
          <button type="button" className="avatar-btn" aria-label="選擇新成員的頭像" onClick={() => setPicking("new")}>
            {newEmoji ?? "🙂"}
          </button>
          <input value={newMember} onChange={(e) => setNewMember(e.target.value)} placeholder="新增成員" />
          <button className="small">新增</button>
        </form>
      </section>

      <button className="fab" onClick={() => setEditing({ kind: "new" })} disabled={active.length === 0}>
        ➕ 新增支出
      </button>

      {viewing !== null && memberOf(viewing) && (
        <PersonSheet
          member={memberOf(viewing)!}
          group={group}
          onClose={() => setViewing(null)}
          onOpenExpense={(expense) => {
            setViewing(null);
            setEditing({ kind: "edit", expense });
          }}
        />
      )}

      {poolSheet && (
        <PoolEntrySheet
          groupId={groupId}
          kind={poolSheet}
          onClose={() => setPoolSheet(null)}
          onSaved={async () => {
            setPoolSheet(null);
            await reload();
          }}
        />
      )}

      {picking !== null && (
        <EmojiPicker
          current={picking === "new" ? newEmoji : (memberOf(picking)?.emoji ?? null)}
          onClose={() => setPicking(null)}
          onPick={async (emoji) => {
            const target = picking;
            setPicking(null);
            if (target === "new") setNewEmoji(emoji);
            else await act(() => api.setMemberEmoji(groupId, target, emoji));
          }}
        />
      )}

      {editing && (
        <ExpenseForm
          groupId={groupId}
          members={active}
          allMembers={group.members}
          defaultPayer={me}
          expense={editing.kind === "edit" ? editing.expense : null}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await reload();
          }}
        />
      )}
    </main>
  );
}
