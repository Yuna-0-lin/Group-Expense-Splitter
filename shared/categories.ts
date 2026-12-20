// Expense categories, picked with emoji buttons instead of typing a description.

export const CATEGORIES = [
  { id: "food", icon: "🍜", label: "餐飲" },
  { id: "snack", icon: "🍢", label: "小吃" },
  { id: "drink", icon: "🧋", label: "飲料" },
  { id: "lodging", icon: "🏨", label: "住宿" },
  { id: "transport", icon: "🚗", label: "交通" },
  { id: "ticket", icon: "🎟️", label: "門票" },
  { id: "shopping", icon: "🛍️", label: "購物" },
  { id: "gift", icon: "🎁", label: "禮物" },
  { id: "fun", icon: "🎮", label: "娛樂" },
  { id: "medical", icon: "💊", label: "醫藥" },
  { id: "other", icon: "📦", label: "其他" },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]["id"];

export const CATEGORY_IDS = CATEGORIES.map((c) => c.id) as [CategoryId, ...CategoryId[]];

export const categoryOf = (id: CategoryId) => CATEGORIES.find((c) => c.id === id)!;
