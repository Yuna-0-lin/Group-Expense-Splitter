import { type FormEvent, useState } from "react";
import { splitLeadingEmoji } from "../../shared/names.ts";
import { api } from "./api.ts";
import { navigate, recentGroups, rememberGroup } from "./local.ts";

export function Home() {
  const [name, setName] = useState("");
  const [members, setMembers] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const recent = recentGroups();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const parsed = members
        .split(/[\n,]/)
        .map(splitLeadingEmoji)
        .filter((m) => m.name);
      const group = await api.createGroup(name, parsed);
      rememberGroup({ id: group.id, name: group.name });
      navigate(`/g/${group.id}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="page">
      <h1 className="brand">💸 分帳趣</h1>
      <p className="muted">和朋友一起分攤旅費。免註冊，分享群組連結即可。</p>

      <form className="card stack" onSubmit={submit}>
        <h2>✨ 建立群組</h2>
        <label>
          🏷️ 群組名稱
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="東京旅行 2026" required />
        </label>
        <label>
          👤 成員 <span className="muted">（每行一位，名字前可加 emoji 當頭像）</span>
          <textarea
            value={members}
            onChange={(e) => setMembers(e.target.value)}
            rows={4}
            placeholder={"🐶 小明\n🐱 Bob\nCat"}
            required
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="primary" disabled={busy}>
          🚀 建立群組
        </button>
      </form>

      {recent.length > 0 && (
        <section className="card">
          <h2>👥 我的群組</h2>
          <ul className="list">
            {recent.map((g) => (
              <li key={g.id}>
                <a
                  href={`/g/${g.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(`/g/${g.id}`);
                  }}
                >
                  {g.name}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
