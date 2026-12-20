// Ways a member can be paid, shown in a dropdown. `id` is the API value; the rest is display only.

export const TRANSFER_METHODS = [
  { id: "bank", icon: "🏦", label: "銀行轉帳", hint: "銀行代碼 帳號，例如 822 1234567890" },
  { id: "linepay", icon: "💚", label: "LINE Pay", hint: "手機號碼或 LINE ID" },
  { id: "jkopay", icon: "🛍️", label: "街口支付", hint: "手機號碼或街口帳號" },
  { id: "taiwanpay", icon: "🇹🇼", label: "台灣Pay", hint: "手機號碼" },
  { id: "easywallet", icon: "🚇", label: "悠遊付", hint: "手機號碼" },
  { id: "pxpay", icon: "🛒", label: "全支付", hint: "手機號碼" },
  { id: "pipay", icon: "🟣", label: "Pi 拍錢包", hint: "手機號碼" },
  { id: "paypal", icon: "🅿️", label: "PayPal", hint: "PayPal 帳號或連結" },
  { id: "other", icon: "💳", label: "其他", hint: "付款方式與帳號" },
] as const;

export type TransferMethodId = (typeof TRANSFER_METHODS)[number]["id"];

export const TRANSFER_METHOD_IDS = TRANSFER_METHODS.map((m) => m.id) as [TransferMethodId, ...TransferMethodId[]];

/** One way to pay a member: the method from the dropdown plus the account to copy. */
export interface TransferMethod {
  method: TransferMethodId;
  detail: string;
}

export const MAX_TRANSFER_METHODS = 8;
export const MAX_TRANSFER_DETAIL = 100;
