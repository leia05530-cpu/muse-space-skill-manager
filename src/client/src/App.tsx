import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, setFailureNoticeText } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

setFailureNoticeText(() => "操作失败，请稍后重试。");

const FIELDS = actionFields<typeof Actions>();

type Skill = ApiResponse<typeof api, "getState">["skills"][number];
type FlagKind = Skill["flags"][number]["kind"];

const FLAG_META: Record<FlagKind, { label: string; color: string; bg: string }> = {
  conflict: { label: "冲突", color: "var(--flag-conflict)", bg: "var(--flag-conflict-bg)" },
  duplicate: { label: "重复", color: "var(--flag-duplicate)", bg: "var(--flag-duplicate-bg)" },
  idle: { label: "闲置", color: "var(--flag-idle)", bg: "var(--flag-idle-bg)" },
};

function lastUsedLabel(iso: string | null): string {
  if (!iso) return "从未使用";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return "今天用过";
  if (days === 1) return "昨天用过";
  return `${days} 天前用过`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }
}

type FormState = {
  name: string;
  category: string;
  description: string;
  invocation: string;
  triggers: string;
};

const EMPTY_FORM: FormState = { name: "", category: "", description: "", invocation: "", triggers: "" };

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("全部");
  const [flagFilter, setFlagFilter] = useState<"all" | FlagKind | "clean">("all");
  const [sort, setSort] = useState<"recent" | "count" | "name">("recent");
  const [toast, setToast] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [profileScene, setProfileScene] = useState("");
  const [editingProfile, setEditingProfile] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(""), 2600);
  };

  const saveProfile = useMutation({
    mutationFn: (args: { name: string; scene: string }) => api.saveProfile(args),
    onSuccess: () => {
      setEditingProfile(false);
      showToast("资料已保存");
    },
    onError: () => showToast("保存失败，请重试"),
    onSettled: invalidate,
  });
  const saveSkill = useMutation({
    mutationFn: async () =>
      editingId === null
        ? await api.createSkill(form)
        : await api.updateSkill({ id: editingId, ...form }),
    onSuccess: () => {
      setFormOpen(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      showToast(editingId === null ? "技能卡已新建" : "技能卡已更新");
    },
    onError: (e) => setFormError(e instanceof Error ? e.message : "保存失败，请重试"),
    onSettled: invalidate,
  });
  const deleteSkill = useMutation({
    mutationFn: (id: number) => api.deleteSkill({ id }),
    onSuccess: () => {
      setConfirmDeleteId(null);
      showToast("已删除");
    },
    onError: () => showToast("删除失败，请重试"),
    onSettled: invalidate,
  });
  const recordUse = useMutation({
    mutationFn: (id: number) => api.recordUse({ id }),
    onError: () => {},
    onSettled: invalidate,
  });
  const clearExamples = useMutation({
    mutationFn: () => api.clearExamples({}),
    onSuccess: (r) => {
      setConfirmClear(false);
      showToast(`已清空 ${r.removed} 张示例卡`);
    },
    onError: () => showToast("清空失败，请重试"),
    onSettled: invalidate,
  });
  const loadExamples = useMutation({
    mutationFn: () => api.loadExamples({}),
    onSuccess: (r) => showToast(r.added > 0 ? `已载入 ${r.added} 张示例卡` : "示例卡已存在"),
    onError: () => showToast("载入失败，请重试"),
    onSettled: invalidate,
  });

  const skills = useMemo(() => state.data?.skills ?? [], [state.data]);
  const categories = useMemo(
    () => ["全部", ...Array.from(new Set(skills.map((s) => s.category)))],
    [skills],
  );
  const flagCounts = useMemo(() => {
    const counts: Record<FlagKind, number> = { conflict: 0, duplicate: 0, idle: 0 };
    for (const s of skills) for (const f of s.flags) counts[f.kind] += 1;
    return counts;
  }, [skills]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = skills.filter((s) => {
      if (category !== "全部" && s.category !== category) return false;
      if (flagFilter === "clean" && s.flags.length > 0) return false;
      if (flagFilter !== "all" && flagFilter !== "clean" && !s.flags.some((f) => f.kind === flagFilter))
        return false;
      if (!q) return true;
      return [s.name, s.category, s.description, s.invocation, s.triggers]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
    const sorted = [...filtered];
    if (sort === "count") sorted.sort((a, b) => b.useCount - a.useCount);
    else if (sort === "name") sorted.sort((a, b) => a.name.localeCompare(b.name, "zh"));
    else
      sorted.sort((a, b) => {
        const at = a.lastUsedAt ? new Date(a.lastUsedAt).getTime() : 0;
        const bt = b.lastUsedAt ? new Date(b.lastUsedAt).getTime() : 0;
        return bt - at || b.useCount - a.useCount;
      });
    return sorted;
  }, [skills, search, category, flagFilter, sort]);

  const onCopy = async (skill: Skill) => {
    const ok = await copyText(skill.invocation);
    if (ok) {
      setCopiedId(skill.id);
      window.setTimeout(() => setCopiedId(null), 2000);
      showToast(`已复制「${skill.name}」调用语句，粘贴到对话即可`);
      recordUse.mutate(skill.id);
    } else {
      showToast("复制失败，请长按调用语句手动复制");
    }
  };

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFormError("");
    setFormOpen(true);
  };
  const openEdit = (skill: Skill) => {
    setEditingId(skill.id);
    setForm({
      name: skill.name,
      category: skill.category,
      description: skill.description,
      invocation: skill.invocation,
      triggers: skill.triggers,
    });
    setFormError("");
    setFormOpen(true);
  };
  const submitForm = (e: FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return setFormError("请填写技能名称");
    if (!form.invocation.trim()) return setFormError("请填写调用语句——复制后粘贴到对话里的那句话");
    setFormError("");
    saveSkill.mutate();
  };

  const profile = state.data?.profile;
  const totalUses = skills.reduce((n, s) => n + s.useCount, 0);
  const flagged = skills.filter((s) => s.flags.length > 0).length;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-4 pb-28">
        <header className="pt-5">
          <h1 className="font-display text-3xl font-bold">技能卡片库</h1>
          <p className="mt-1 text-sm text-[var(--dim)]">
            搜到技能，一键复制调用语句粘贴到对话里。重复、冲突、闲置会自动标色提醒。
          </p>
          <div className="mt-4 grid grid-cols-4 gap-2 text-center">
            {[
              { n: skills.length, label: "技能卡" },
              { n: Math.max(categories.length - 1, 0), label: "分类" },
              { n: totalUses, label: "累计调用" },
              { n: flagged, label: "带标记" },
            ].map((s) => (
              <div key={s.label} className="rounded-[var(--radius)] bg-[var(--surface)] px-1 py-3">
                <div className="text-xl font-bold">{s.n}</div>
                <div className="text-xs text-[var(--dim)]">{s.label}</div>
              </div>
            ))}
          </div>
        </header>

        {state.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">正在载入技能卡…</p>}
        {state.error && (
          <div className="mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-4 text-sm">
            <p>载入失败，请重试。</p>
            <button
              type="button"
              onClick={() => state.refetch()}
              className="mt-2 rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)]"
            >
              重新载入
            </button>
          </div>
        )}

        {state.data && profile && (!profile.onboarded || editingProfile) && (
          <section aria-label="个人资料" className="mt-5 rounded-[var(--radius)] bg-[var(--surface)] p-4">
            <h2 className="font-display text-lg font-bold">
              {profile.onboarded ? "修改资料" : "先简单介绍一下自己"}
            </h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              填上称呼和主要用途，卡片库就归你了；也可以直接跳过，之后随时能改。
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="profile-name" className="text-sm font-medium">你的称呼</label>
                <input
                  id="profile-name"
                  {...FIELDS.saveProfile.name}
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder="例如：小明"
                  className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor="profile-scene" className="text-sm font-medium">主要用途</label>
                <input
                  id="profile-scene"
                  {...FIELDS.saveProfile.scene}
                  value={profileScene}
                  onChange={(e) => setProfileScene(e.target.value)}
                  placeholder="例如：写文案和做视频"
                  className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2"
                />
              </div>
            </div>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                disabled={saveProfile.isPending}
                onClick={() => saveProfile.mutate({ name: profileName.trim(), scene: profileScene.trim() })}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)] disabled:opacity-50"
              >
                保存并开始
              </button>
              <button
                type="button"
                disabled={saveProfile.isPending}
                onClick={() =>
                  profile.onboarded
                    ? setEditingProfile(false)
                    : saveProfile.mutate({ name: "", scene: "" })
                }
                className="rounded-lg border border-[var(--border)] px-4 py-2"
              >
                {profile.onboarded ? "取消" : "跳过"}
              </button>
            </div>
          </section>
        )}

        {state.data && profile?.onboarded && !editingProfile && (profile.name || profile.scene) && (
          <p className="mt-4 flex flex-wrap items-center gap-2 text-sm text-[var(--dim)]">
            <span>
              {profile.name ? `${profile.name} 的技能库` : "我的技能库"}
              {profile.scene ? ` · 主要用途：${profile.scene}` : ""}
            </span>
            <button
              type="button"
              onClick={() => {
                setProfileName(profile.name);
                setProfileScene(profile.scene);
                setEditingProfile(true);
              }}
              className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs"
            >
              修改资料
            </button>
          </p>
        )}

        {state.data && (
          <>
            <div className="mt-5 flex gap-2">
              <input
                aria-label="搜索技能卡"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索名称、分类、触发词或调用语句…"
                className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5"
              />
              <button
                type="button"
                onClick={openCreate}
                className="shrink-0 rounded-lg bg-[var(--accent)] px-4 py-2.5 font-medium text-[var(--on-accent)]"
              >
                ＋ 新建技能卡
              </button>
            </div>

            <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="按分类筛选">
              {categories.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={category === c}
                  onClick={() => setCategory(c)}
                  className={`rounded-full px-3 py-1.5 text-sm ${
                    category === c
                      ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                      : "bg-[var(--surface)] text-[var(--dim)]"
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="按标记筛选">
              {(
                [
                  { key: "all", label: "全部标记" },
                  { key: "conflict", label: `冲突 ${flagCounts.conflict}` },
                  { key: "duplicate", label: `重复 ${flagCounts.duplicate}` },
                  { key: "idle", label: `闲置 ${flagCounts.idle}` },
                  { key: "clean", label: "无标记" },
                ] as const
              ).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={flagFilter === f.key}
                  onClick={() => setFlagFilter(f.key)}
                  className={`rounded-full px-3 py-1.5 text-sm ${
                    flagFilter === f.key
                      ? "bg-[var(--text)] font-medium text-[var(--bg)]"
                      : "bg-[var(--surface)] text-[var(--dim)]"
                  }`}
                >
                  {f.key !== "all" && f.key !== "clean" && (
                    <span
                      aria-hidden
                      className="mr-1 inline-block h-2 w-2 rounded-full align-middle"
                      style={{ background: FLAG_META[f.key].color }}
                    />
                  )}
                  {f.label}
                </button>
              ))}
              <label className="ml-auto flex items-center gap-1 text-sm text-[var(--dim)]">
                排序
                <select
                  aria-label="排序方式"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as typeof sort)}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[var(--text)]"
                >
                  <option value="recent">最近使用</option>
                  <option value="count">使用次数</option>
                  <option value="name">名称</option>
                </select>
              </label>
            </div>

            <p className="mt-3 text-xs leading-5 text-[var(--dim)]">
              标记说明：
              <span style={{ color: "var(--flag-conflict)" }}>冲突</span>＝与别的卡共享触发词，调用可能串台；
              <span style={{ color: "var(--flag-duplicate)" }}>重复</span>＝名称或调用语句与别的卡相同；
              <span style={{ color: "var(--flag-idle)" }}>闲置</span>＝30 天没用过，或建卡 14 天从未使用。
            </p>

            <section aria-label="技能卡列表" className="mt-4 grid gap-3 sm:grid-cols-2">
              {visible.map((skill) => (
                <article
                  key={skill.id}
                  className="flex flex-col rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="font-display mr-1 text-lg font-bold">{skill.name}</h3>
                    {skill.flags.map((f) => (
                      <span
                        key={f.kind}
                        className="rounded-full px-2 py-0.5 text-xs font-medium"
                        style={{ color: FLAG_META[f.kind].color, background: FLAG_META[f.kind].bg }}
                      >
                        {FLAG_META[f.kind].label}
                      </span>
                    ))}
                    {skill.isExample && (
                      <span className="rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs text-[var(--dim)]">
                        示例
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-[var(--dim)]">
                    {skill.category} · 使用 {skill.useCount} 次 · {lastUsedLabel(skill.lastUsedAt)}
                  </p>
                  {skill.description && <p className="mt-2 text-sm leading-6">{skill.description}</p>}
                  {skill.triggers.trim() && (
                    <p className="mt-2 flex flex-wrap gap-1">
                      {skill.triggers
                        .split(/[,，、/;；\s]+/)
                        .filter(Boolean)
                        .map((t) => (
                          <span
                            key={t}
                            className="rounded-md bg-[var(--surface-alt)] px-1.5 py-0.5 text-xs text-[var(--dim)]"
                          >
                            触发词：{t}
                          </span>
                        ))}
                    </p>
                  )}
                  {skill.flags.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {skill.flags.map((f) => (
                        <li
                          key={f.kind}
                          className="rounded-lg px-2.5 py-1.5 text-xs leading-5"
                          style={{ color: FLAG_META[f.kind].color, background: FLAG_META[f.kind].bg }}
                        >
                          {FLAG_META[f.kind].label}：{f.reason}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="font-invoke mt-3 flex-1 rounded-lg bg-[var(--bg)] px-3 py-2.5 text-sm leading-6">
                    {skill.invocation}
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => onCopy(skill)}
                      aria-label={`复制「${skill.name}」的调用语句`}
                      className="flex-1 rounded-lg bg-[var(--copy)] px-3 py-2.5 font-medium text-[var(--on-copy)]"
                    >
                      {copiedId === skill.id ? "已复制 ✓" : "复制调用语句"}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(skill)}
                      aria-label={`编辑「${skill.name}」`}
                      className="rounded-lg border border-[var(--border)] px-3 py-2.5"
                    >
                      编辑
                    </button>
                    {confirmDeleteId === skill.id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => deleteSkill.mutate(skill.id)}
                          aria-label={`确认删除「${skill.name}」`}
                          className="rounded-lg bg-[var(--flag-conflict)] px-3 py-2.5 font-medium text-white"
                        >
                          确认删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-lg border border-[var(--border)] px-3 py-2.5"
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(skill.id)}
                        aria-label={`删除「${skill.name}」`}
                        className="rounded-lg border border-[var(--border)] px-3 py-2.5 text-[var(--dim)]"
                      >
                        删除
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </section>

            {visible.length === 0 && (
              <div className="mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center">
                <p className="font-display text-lg font-bold">
                  {skills.length === 0 ? "卡片库还是空的" : "没有符合条件的技能卡"}
                </p>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  {skills.length === 0
                    ? "新建第一张技能卡，或载入示例看看效果。"
                    : "换个关键词、分类或标记筛选试试。"}
                </p>
                <div className="mt-4 flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={openCreate}
                    className="rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)]"
                  >
                    ＋ 新建技能卡
                  </button>
                  {skills.length === 0 && (
                    <button
                      type="button"
                      onClick={() => loadExamples.mutate()}
                      className="rounded-lg border border-[var(--border)] px-4 py-2"
                    >
                      载入示例
                    </button>
                  )}
                </div>
              </div>
            )}

            <footer className="mt-8 flex flex-wrap items-center gap-2 text-sm text-[var(--dim)]">
              {state.data.exampleCount > 0 ? (
                confirmClear ? (
                  <>
                    <span>确定清空 {state.data.exampleCount} 张示例卡？自己建的卡不受影响。</span>
                    <button
                      type="button"
                      onClick={() => clearExamples.mutate()}
                      className="rounded-lg bg-[var(--flag-conflict)] px-3 py-1.5 font-medium text-white"
                    >
                      确认清空示例
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5"
                  >
                    清空示例卡（{state.data.exampleCount} 张）
                  </button>
                )
              ) : (
                skills.length > 0 && (
                  <button
                    type="button"
                    onClick={() => loadExamples.mutate()}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5"
                  >
                    重新载入示例卡
                  </button>
                )
              )}
            </footer>
          </>
        )}
      </main>

      {formOpen && (
        <div
          className="fixed inset-0 z-40 flex items-end bg-black/45 sm:items-center sm:justify-center"
          role="dialog"
          aria-modal="true"
          aria-label={editingId === null ? "新建技能卡" : "编辑技能卡"}
        >
          <form
            onSubmit={submitForm}
            className="max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-[var(--surface)] p-5 pb-safe sm:max-w-lg sm:rounded-2xl"
          >
            <h2 className="font-display text-xl font-bold">
              {editingId === null ? "新建技能卡" : "编辑技能卡"}
            </h2>
            <div className="mt-4 grid gap-3">
              <div>
                <label htmlFor="skill-name" className="text-sm font-medium">技能名称 *</label>
                <input
                  id="skill-name"
                  {...FIELDS.createSkill.name}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="例如：周报生成"
                  className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
                />
              </div>
              <div>
                <label htmlFor="skill-category" className="text-sm font-medium">分类</label>
                <input
                  id="skill-category"
                  {...FIELDS.createSkill.category}
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  placeholder="例如：效率办公（留空为未分类）"
                  list="skill-categories"
                  className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
                />
                <datalist id="skill-categories">
                  {categories.filter((c) => c !== "全部").map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
              <div>
                <label htmlFor="skill-desc" className="text-sm font-medium">说明</label>
                <textarea
                  id="skill-desc"
                  {...FIELDS.createSkill.description}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="这个技能是做什么的、什么时候用"
                  rows={2}
                  className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
                />
              </div>
              <div>
                <label htmlFor="skill-invocation" className="text-sm font-medium">调用语句 *</label>
                <textarea
                  id="skill-invocation"
                  {...FIELDS.createSkill.invocation}
                  value={form.invocation}
                  onChange={(e) => setForm({ ...form, invocation: e.target.value })}
                  placeholder="复制后粘贴到对话里的那句话，例如：请用「周报」技能，把本周工作整理成周报。"
                  rows={3}
                  className="font-invoke mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
                />
              </div>
              <div>
                <label htmlFor="skill-triggers" className="text-sm font-medium">触发词</label>
                <input
                  id="skill-triggers"
                  {...FIELDS.createSkill.triggers}
                  value={form.triggers}
                  onChange={(e) => setForm({ ...form, triggers: e.target.value })}
                  placeholder="用逗号分隔，例如：周报, 汇报（与别的卡重叠会标冲突）"
                  className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5"
                />
              </div>
            </div>
            {formError && (
              <p role="alert" className="mt-3 text-sm" style={{ color: "var(--flag-conflict)" }}>
                {formError}
              </p>
            )}
            <div className="mt-5 flex gap-2">
              <button
                type="submit"
                disabled={saveSkill.isPending}
                className="flex-1 rounded-lg bg-[var(--accent)] px-4 py-2.5 font-medium text-[var(--on-accent)] disabled:opacity-50"
              >
                {saveSkill.isPending ? "保存中…" : editingId === null ? "创建技能卡" : "保存修改"}
              </button>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="rounded-lg border border-[var(--border)] px-4 py-2.5"
              >
                取消
              </button>
            </div>
          </form>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="fixed inset-x-4 bottom-safe-offset-4 z-50 mx-auto max-w-md rounded-xl bg-[var(--text)] px-4 py-3 text-center text-sm font-medium text-[var(--bg)] shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
