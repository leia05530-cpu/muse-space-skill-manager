import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, eq, sql } from "drizzle-orm";
import * as schema from "./schema";

type SkillRow = typeof schema.skills.$inferSelect;

const DAY = 24 * 60 * 60 * 1000;

const skillFields = {
  name: z.string().trim().min(1, "请填写技能名称").max(60),
  category: z.string().trim().max(30).default("未分类"),
  description: z.string().trim().max(300).default(""),
  invocation: z.string().trim().min(1, "请填写调用语句").max(1000),
  triggers: z.string().trim().max(200).default(""),
};

const flagSchema = z.object({
  kind: z.enum(["duplicate", "conflict", "idle"]),
  reason: z.string(),
});

const skillSchema = z.object({
  id: z.number(),
  name: z.string(),
  category: z.string(),
  description: z.string(),
  invocation: z.string(),
  triggers: z.string(),
  useCount: z.number(),
  lastUsedAt: z.string().nullable(),
  isExample: z.boolean(),
  createdAt: z.string(),
  flags: z.array(flagSchema),
});

function normalize(s: string): string {
  return s.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
}

function triggerList(s: string): string[] {
  return s
    .split(/[,，、/;；\s]+/)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

function computeFlags(rows: SkillRow[]): Map<number, { kind: "duplicate" | "conflict" | "idle"; reason: string }[]> {
  const now = Date.now();
  const map = new Map<number, { kind: "duplicate" | "conflict" | "idle"; reason: string }[]>();
  const push = (id: number, kind: "duplicate" | "conflict" | "idle", reason: string) => {
    const list = map.get(id) ?? [];
    if (!list.some((f) => f.kind === kind)) list.push({ kind, reason });
    map.set(id, list);
  };
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i];
    if (!a) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j];
      if (!b) continue;
      const sameName = normalize(a.name) === normalize(b.name) && normalize(a.name) !== "";
      const sameInvocation =
        normalize(a.invocation) === normalize(b.invocation) && normalize(a.invocation) !== "";
      if (sameName || sameInvocation) {
        const what = sameName && sameInvocation ? "名称与调用语句" : sameName ? "名称" : "调用语句";
        push(a.id, "duplicate", `${what}与「${b.name}」相同`);
        push(b.id, "duplicate", `${what}与「${a.name}」相同`);
        continue;
      }
      const bTriggers = new Set(triggerList(b.triggers));
      const shared = triggerList(a.triggers).filter((t) => bTriggers.has(t));
      const first = shared[0];
      if (first) {
        push(a.id, "conflict", `触发词「${first}」与「${b.name}」重叠，调用时可能串台`);
        push(b.id, "conflict", `触发词「${first}」与「${a.name}」重叠，调用时可能串台`);
      }
    }
    if (a.lastUsedAt) {
      const days = Math.floor((now - a.lastUsedAt.getTime()) / DAY);
      if (days >= 30) push(a.id, "idle", `已 ${days} 天未使用`);
    } else if (now - a.createdAt.getTime() >= 14 * DAY) {
      push(a.id, "idle", "建卡后从未使用");
    }
  }
  return map;
}

const EXAMPLES: Array<{
  name: string;
  category: string;
  description: string;
  invocation: string;
  triggers: string;
  useCount: number;
  lastUsedDaysAgo: number | null;
  createdDaysAgo: number;
}> = [
  {
    name: "文档速读总结",
    category: "效率办公",
    description: "长文档快速提炼核心结论、关键数据与待办事项。",
    invocation: "请用「文档速读」技能：提炼这篇文档的核心结论、关键数据和待办事项，分条列出。",
    triggers: "总结, 速读",
    useCount: 12,
    lastUsedDaysAgo: 1,
    createdDaysAgo: 40,
  },
  {
    name: "会议纪要整理",
    category: "效率办公",
    description: "把会议记录整理成结论、待办、负责人和截止时间。",
    invocation: "请用「会议纪要」技能：把下面的会议记录整理成结论、待办、负责人和截止时间。",
    triggers: "纪要, 会议",
    useCount: 8,
    lastUsedDaysAgo: 2,
    createdDaysAgo: 38,
  },
  {
    name: "长文摘要助手",
    category: "写作",
    description: "把长文章压缩成短摘要并列出要点。（与文档速读共享触发词「总结」，演示冲突标记）",
    invocation: "请用「长文摘要」技能：把这篇文章压缩成 200 字摘要，并列出三个要点。",
    triggers: "摘要, 总结",
    useCount: 3,
    lastUsedDaysAgo: 5,
    createdDaysAgo: 30,
  },
  {
    name: "代码审查",
    category: "编程开发",
    description: "检查代码的 bug、安全风险与可读性问题，按严重程度排序。",
    invocation: "请用「代码审查」技能：检查这段代码的 bug、安全风险和可读性问题，按严重程度排序给出修改建议。",
    triggers: "审查, review",
    useCount: 15,
    lastUsedDaysAgo: 0,
    createdDaysAgo: 45,
  },
  {
    name: "代码审查副本",
    category: "编程开发",
    description: "与「代码审查」调用语句完全相同，演示重复标记，可删除或改名区分。",
    invocation: "请用「代码审查」技能：检查这段代码的 bug、安全风险和可读性问题，按严重程度排序给出修改建议。",
    triggers: "审查, review",
    useCount: 1,
    lastUsedDaysAgo: 9,
    createdDaysAgo: 20,
  },
  {
    name: "旅行行程规划",
    category: "生活",
    description: "按天拆解行程，含交通、住宿区域与预算估算。（从未使用，演示闲置标记）",
    invocation: "请用「旅行规划」技能：根据我的目的地、天数和预算，按天排出详细行程。",
    triggers: "旅行, 行程",
    useCount: 0,
    lastUsedDaysAgo: null,
    createdDaysAgo: 60,
  },
  {
    name: "英语润色",
    category: "学习",
    description: "润色英文表达并解释修改原因。（久未使用，演示闲置标记）",
    invocation: "请用「英语润色」技能：润色下面这段英文，保留原意，并逐条解释修改原因。",
    triggers: "英语, 润色",
    useCount: 5,
    lastUsedDaysAgo: 45,
    createdDaysAgo: 70,
  },
  {
    name: "生图提示词",
    category: "创意",
    description: "把想法扩写成结构化的生图提示词，含构图、光影与风格。",
    invocation: "请用「生图提示词」技能：把我的想法扩写成包含主体、构图、光影、风格的生图提示词。",
    triggers: "生图, 提示词",
    useCount: 20,
    lastUsedDaysAgo: 0,
    createdDaysAgo: 50,
  },
  {
    name: "数据分析助手",
    category: "数据",
    description: "解读表格数据，找出趋势、异常与可行动的结论。",
    invocation: "请用「数据分析」技能：分析这份数据，指出趋势、异常点和可行动的结论。",
    triggers: "数据, 图表",
    useCount: 6,
    lastUsedDaysAgo: 3,
    createdDaysAgo: 25,
  },
];

async function insertExamples(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  await db.insert(schema.skills).values(
    EXAMPLES.map((e) => ({
      name: e.name,
      category: e.category,
      description: e.description,
      invocation: e.invocation,
      triggers: e.triggers,
      useCount: e.useCount,
      lastUsedAt: e.lastUsedDaysAgo === null ? null : new Date(now - e.lastUsedDaysAgo * DAY),
      isExample: 1,
      createdAt: new Date(now - e.createdDaysAgo * DAY),
      updatedAt: new Date(now - e.createdDaysAgo * DAY),
    })),
  );
  return EXAMPLES.length;
}

async function getSetting(ctx: Ctx, key: string): Promise<string> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.settings).where(eq(schema.settings.key, key));
  return rows[0]?.value ?? "";
}

async function setSetting(ctx: Ctx, key: string, value: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}

export const Actions = {
  getState: defineAction({
    description: "读取全部技能卡（含重复/冲突/闲置标记与使用次数）和个人资料；首次打开自动载入可清空的示例卡。",
    request: z.object({}),
    response: z.object({
      skills: z.array(skillSchema),
      profile: z.object({
        name: z.string(),
        scene: z.string(),
        onboarded: z.boolean(),
      }),
      exampleCount: z.number(),
    }),
    async handler(ctx) {
      if ((await getSetting(ctx, "seeded")) !== "1") {
        await insertExamples(ctx);
        await setSetting(ctx, "seeded", "1");
      }
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.skills).orderBy(asc(schema.skills.id));
      const flags = computeFlags(rows);
      return {
        skills: rows.map((r) => ({
          id: r.id,
          name: r.name,
          category: r.category,
          description: r.description,
          invocation: r.invocation,
          triggers: r.triggers,
          useCount: r.useCount,
          lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
          isExample: r.isExample === 1,
          createdAt: r.createdAt.toISOString(),
          flags: flags.get(r.id) ?? [],
        })),
        profile: {
          name: await getSetting(ctx, "profile_name"),
          scene: await getSetting(ctx, "profile_scene"),
          onboarded: (await getSetting(ctx, "onboarded")) === "1",
        },
        exampleCount: rows.filter((r) => r.isExample === 1).length,
      };
    },
  }),

  saveProfile: defineAction({
    description: "保存首次引导填写的称呼与主要用途（也可跳过，之后可修改）。",
    request: z.object({
      name: z.string().trim().max(30).default(""),
      scene: z.string().trim().max(60).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await setSetting(ctx, "profile_name", args.name);
      await setSetting(ctx, "profile_scene", args.scene);
      await setSetting(ctx, "onboarded", "1");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  createSkill: defineAction({
    description: "新建一张技能卡：名称、分类、说明、调用语句与触发词。",
    request: z.object(skillFields),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .insert(schema.skills)
        .values({
          name: args.name,
          category: args.category || "未分类",
          description: args.description,
          invocation: args.invocation,
          triggers: args.triggers,
          isExample: 0,
        })
        .returning();
      if (!row) throw new Error("新建失败，请重试");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  updateSkill: defineAction({
    description: "编辑一张技能卡的名称、分类、说明、调用语句与触发词。",
    request: z.object({ id: z.number().int().positive(), ...skillFields }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.skills)
        .set({
          name: args.name,
          category: args.category || "未分类",
          description: args.description,
          invocation: args.invocation,
          triggers: args.triggers,
          updatedAt: new Date(),
        })
        .where(eq(schema.skills.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteSkill: defineAction({
    description: "删除一张技能卡。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.skills).where(eq(schema.skills.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  recordUse: defineAction({
    description: "记录一次调用：使用次数加一并更新最近使用时间（复制调用语句时自动调用）。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ useCount: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .update(schema.skills)
        .set({ useCount: sql`${schema.skills.useCount} + 1`, lastUsedAt: new Date() })
        .where(eq(schema.skills.id, args.id))
        .returning();
      ctx.invalidateQueries();
      return { useCount: row?.useCount ?? 0 };
    },
  }),

  clearExamples: defineAction({
    description: "清空全部示例卡，只保留自己新建的技能卡。",
    request: z.object({}),
    response: z.object({ removed: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const before = await db.select().from(schema.skills).where(eq(schema.skills.isExample, 1));
      await db.delete(schema.skills).where(eq(schema.skills.isExample, 1));
      ctx.invalidateQueries();
      return { removed: before.length };
    },
  }),

  loadExamples: defineAction({
    description: "重新载入示例卡（当前没有示例卡时可用）。",
    request: z.object({}),
    response: z.object({ added: z.number() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.skills).where(eq(schema.skills.isExample, 1));
      if (existing.length > 0) return { added: 0 };
      const added = await insertExamples(ctx);
      ctx.invalidateQueries();
      return { added };
    },
  }),
} satisfies ActionsModule;
