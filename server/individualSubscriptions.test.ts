import { beforeEach, describe, expect, it, vi } from "vitest";
import { auditLogs, cashBalances, cashMovements, contacts, currencies, individualSubscriptionAccounts, individualSubscriptionAdjustments, individualSubscriptionCashBalances, individualSubscriptionCashMovements, individualSubscriptionCharges, individualSubscriptionPayments, individualSubscriptions, invoices, receipts } from "../drizzle/schema";

const state = vi.hoisted(() => ({
  inserts: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
  updates: [] as Array<{ table: unknown; values: Record<string, unknown> }>,
  deletes: [] as Array<{ table: unknown }>,
  charge: { id: 501, accountId: 88, currencyCode: "YER", amount: "4000.00", paidAmount: "0.00", discountAmount: "0.00", description: "اشتراك إنترنت", chargedAt: new Date("2026-08-25T09:00:00Z"), notes: null, status: "unpaid" },
  charges: null as Array<Record<string, unknown>> | null,
  payments: [] as Array<Record<string, unknown>>,
}));

vi.mock("./db", () => {
  const db = {
    transaction: async (callback: (transaction: typeof db) => Promise<unknown>) => callback(db),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        state.inserts.push({ table, values });
        const result = [{ insertId: state.inserts.length }];
        return Object.assign(Promise.resolve(result), { onDuplicateKeyUpdate: async () => result });
      },
    }),
    select: () => ({
      from: (table: unknown) => {
        const rows = table === individualSubscriptionAccounts
          ? [{ id: 88, name: "خالد الخضر", status: "active" }]
          : table === individualSubscriptionCharges
            ? (state.charges ? state.charges : [state.charge])
            : table === individualSubscriptionPayments
              ? state.payments
              : table === currencies
                ? [{ code: "YER" }]
                : [];
        const queryObj: any = {
          where: () => queryObj,
          orderBy: () => queryObj,
          limit: async () => rows,
          then: (resolve: any, reject?: any) => Promise.resolve(rows).then(resolve, reject),
        };
        return queryObj;
      },
    }),
    execute: async () => [],
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          state.updates.push({ table, values });
          if (table === individualSubscriptionPayments && state.payments[0] && typeof values.amount === "string") {
            state.payments[0] = { ...state.payments[0], ...values };
          }
          return [{ affectedRows: 1 }];
        },
      }),
    }),
    delete: (table: unknown) => ({
      where: async () => {
        state.deletes.push({ table });
        if (table === individualSubscriptionPayments) {
          state.payments = [];
        }
        return [{ affectedRows: 1 }];
      },
    }),
  };
  return { getDb: async () => db };
});

import { createIndividualSubscriptionAccount, createIndividualSubscriptionCharge, createIndividualSubscriptionDiscount, deleteIndividualSubscriptionPayment, findLegacySplitPaymentGroups, recordIndividualSubscriptionPayment, updateIndividualSubscriptionCharge, updateIndividualSubscriptionPayment } from "./accounting";

describe("حسابات اشتراكات الأفراد المستقلة", () => {
  beforeEach(() => {
    state.inserts.splice(0);
    state.updates.splice(0);
    state.deletes.splice(0);
    state.charges = null;
    state.payments = [];
    state.charge = { id: 501, accountId: 88, currencyCode: "YER", amount: "4000.00", paidAmount: "0.00", discountAmount: "0.00", description: "اشتراك إنترنت", chargedAt: new Date("2026-08-25T09:00:00Z"), notes: null, status: "unpaid" };
  });

  it("يفتح الحساب والسجل الأولي فقط دون إنشاء أي عميل أو فاتورة أو حركة صندوق", async () => {
    await createIndividualSubscriptionAccount(7, {
      name: "أحمد",
      phone: "+967777000000",
      initialSubscription: { name: "واي فاي المنزل", status: "active" },
    });

    const insertedTables = state.inserts.map(row => row.table);
    expect(insertedTables).toContain(individualSubscriptionAccounts);
    expect(insertedTables).toContain(individualSubscriptions);
    expect(insertedTables).toContain(auditLogs);
    expect(insertedTables).not.toContain(contacts);
    expect(insertedTables).not.toContain(invoices);
    expect(insertedTables).not.toContain(cashMovements);

    const accountInsert = state.inserts.find(row => row.table === individualSubscriptionAccounts)?.values;
    expect(accountInsert).toMatchObject({ name: "أحمد", phone: "+967777000000", status: "active", createdByUserId: 7 });
    expect(accountInsert).not.toHaveProperty("contactId");
    expect(accountInsert).not.toHaveProperty("packageId");
  });

  it("يسجل مبلغ الاشتراك والسداد في صندوق الأفراد فقط دون فاتورة أو سند قبض أو صندوق عام", async () => {
    await createIndividualSubscriptionCharge(7, { accountId: 88, currencyCode: "YER", amount: "4000", chargedAt: new Date("2026-08-25T09:00:00Z") });
    await recordIndividualSubscriptionPayment(7, { accountId: 88, chargeId: 501, amount: "4000", paymentDate: new Date("2026-08-25T10:00:00Z") });

    const insertedTables = state.inserts.map(row => row.table);
    expect(insertedTables).toContain(individualSubscriptionCharges);
    expect(insertedTables).toContain(individualSubscriptionPayments);
    expect(insertedTables).toContain(individualSubscriptionCashMovements);
    expect(insertedTables).toContain(individualSubscriptionCashBalances);
    expect(insertedTables).not.toContain(invoices);
    expect(insertedTables).not.toContain(receipts);
    expect(insertedTables).not.toContain(cashMovements);
    expect(insertedTables).not.toContain(cashBalances);
    expect(insertedTables).not.toContain(contacts);

    const payment = state.inserts.find(row => row.table === individualSubscriptionPayments)?.values;
    const movement = state.inserts.find(row => row.table === individualSubscriptionCashMovements)?.values;
    expect(payment).toMatchObject({ accountId: 88, chargeId: 501, amount: "4000.00", currencyCode: "YER" });
    expect(movement).toMatchObject({ direction: "in", type: "payment", amount: "4000.00", currencyCode: "YER" });
    expect(state.updates.some(row => row.table === individualSubscriptionCharges && row.values.status === "paid")).toBe(true);
  });

  it("يعدل مبلغ الاشتراك ويسجل خصماً دون أي حركة نقدية", async () => {
    await updateIndividualSubscriptionCharge(7, { accountId: 88, chargeId: 501, description: "اشتراك خالد", amount: "5000", chargedAt: new Date("2026-08-25T09:00:00Z") });
    await createIndividualSubscriptionDiscount(7, { accountId: 88, chargeId: 501, amount: "500", adjustmentDate: new Date("2026-08-25T10:00:00Z"), notes: "تخفيض" });

    const insertedTables = state.inserts.map(row => row.table);
    expect(insertedTables).toContain(individualSubscriptionAdjustments);
    expect(insertedTables).not.toContain(individualSubscriptionPayments);
    expect(insertedTables).not.toContain(individualSubscriptionCashMovements);
    expect(insertedTables).not.toContain(individualSubscriptionCashBalances);
    expect(insertedTables).not.toContain(cashMovements);
    expect(insertedTables).not.toContain(cashBalances);
    expect(state.updates.some(row => row.table === individualSubscriptionCharges && row.values.amount === "5000.00")).toBe(true);
    expect(state.updates.some(row => row.table === individualSubscriptionCharges && row.values.discountAmount === "500.00")).toBe(true);
  });

  it("يقبل دفعة جزئية (مثلاً 30,000 من أصل 50,000) ويضع الحالة جزئي ويدرج المبلغ في الصندوق", async () => {
    state.charge = {
      id: 501,
      accountId: 88,
      currencyCode: "YER",
      amount: "50000.00",
      paidAmount: "0.00",
      discountAmount: "0.00",
      description: "اشتراك إنترنت 50 ألف",
      chargedAt: new Date("2026-08-25T09:00:00Z"),
      notes: null,
      status: "unpaid",
    };

    const res = await recordIndividualSubscriptionPayment(7, {
      accountId: 88,
      chargeId: 501,
      amount: "30,000", // with comma
      paymentDate: new Date("2026-08-25T11:00:00Z"),
    });

    expect(res.amount).toBe("30000.00");
    expect(res.status).toBe("partial");

    const payment = state.inserts.find(row => row.table === individualSubscriptionPayments)?.values;
    const movement = state.inserts.find(row => row.table === individualSubscriptionCashMovements)?.values;
    expect(payment).toMatchObject({ accountId: 88, chargeId: 501, amount: "30000.00", currencyCode: "YER" });
    expect(movement).toMatchObject({ direction: "in", type: "payment", amount: "30000.00", currencyCode: "YER" });

    // Status on charge must be 'partial' and paidAmount must be '30000.00'
    const chargeUpdate = state.updates.find(row => row.table === individualSubscriptionCharges);
    expect(chargeUpdate?.values).toMatchObject({ paidAmount: "30000.00", status: "partial" });
  });

  it("يوزع سداد 30,000 تلقائياً على اشتراكين (25,000 + 25,000) فيغلق الأول ويجعل الثاني جزئياً", async () => {
    state.charges = [
      {
        id: 101,
        accountId: 88,
        currencyCode: "YER",
        amount: "25000.00",
        paidAmount: "0.00",
        discountAmount: "0.00",
        description: "اشتراك الشهر الأول",
        chargedAt: new Date("2026-08-01T09:00:00Z"),
        notes: null,
        status: "unpaid",
      },
      {
        id: 102,
        accountId: 88,
        currencyCode: "YER",
        amount: "25000.00",
        paidAmount: "0.00",
        discountAmount: "0.00",
        description: "اشتراك الشهر الثاني",
        chargedAt: new Date("2026-09-01T09:00:00Z"),
        notes: null,
        status: "unpaid",
      },
    ];

    // Pay 30,000 with auto allocation (chargeId omitted / null)
    const res = await recordIndividualSubscriptionPayment(7, {
      accountId: 88,
      amount: "30000",
      paymentDate: new Date("2026-09-02T10:00:00Z"),
    });

    expect(res.amount).toBe("30000.00");

    const payments = state.inserts.filter(row => row.table === individualSubscriptionPayments);
    // Stored as ONE single unified receipt voucher of 30,000.00 (not split!)
    expect(payments.length).toBe(1);
    expect(payments[0].values).toMatchObject({ chargeId: 101, amount: "30000.00" });

    // Updates on charges: first charge gets 25,000 (paid), second charge gets 5,000 (partial)
    const updates = state.updates.filter(row => row.table === individualSubscriptionCharges);
    expect(updates[0].values).toMatchObject({ paidAmount: "25000.00", status: "paid" });
    expect(updates[1].values).toMatchObject({ paidAmount: "5000.00", status: "partial" });
  });

  it("يقبل مبلغاً زائداً (مثلاً 82,000 بينما عليه 72,000) فيحفظه كسند قبض واحد بمبلغ 82,000 ويسدد الـ 72,000 ويبقى له 10,000 رصيد", async () => {
    state.charge = {
      id: 601,
      accountId: 88,
      currencyCode: "YER",
      amount: "72000.00",
      paidAmount: "0.00",
      discountAmount: "0.00",
      description: "اشتراك همام",
      chargedAt: new Date("2026-09-01T09:00:00Z"),
      notes: null,
      status: "unpaid",
    };

    const res = await recordIndividualSubscriptionPayment(7, {
      accountId: 88,
      amount: "82000",
      paymentDate: new Date("2026-09-05T10:00:00Z"),
    });

    expect(res.amount).toBe("82000.00");
    expect(res.creditAdded).toBe("10000.00");

    // Stored as ONE single receipt of 82,000.00 (not split into 72,000 + 10,000!)
    const payments = state.inserts.filter(row => row.table === individualSubscriptionPayments);
    expect(payments.length).toBe(1);
    expect(payments[0].values).toMatchObject({ chargeId: 601, amount: "82000.00", currencyCode: "YER" });

    const chargeUpdate = state.updates.find(row => row.table === individualSubscriptionCharges);
    expect(chargeUpdate?.values).toMatchObject({ paidAmount: "72000.00", status: "paid" });

    const cashMovementsRows = state.inserts.filter(row => row.table === individualSubscriptionCashMovements);
    expect(cashMovementsRows.length).toBe(1);
    expect(cashMovementsRows[0].values).toMatchObject({ direction: "in", amount: "82000.00" });
  });

  it("يقبل إيداع دفعة مقدمة في الحساب حتى عند عدم وجود مبالغ مستحقة بعد", async () => {
    state.charges = [];

    const res = await recordIndividualSubscriptionPayment(7, {
      accountId: 88,
      amount: "20000",
      paymentDate: new Date("2026-09-06T10:00:00Z"),
      notes: "تأمين اشتراك قادم",
    });

    expect(res.amount).toBe("20000.00");
    expect(res.creditAdded).toBe("20000.00");
    expect(res.chargeId).toBeNull();

    const payments = state.inserts.filter(row => row.table === individualSubscriptionPayments);
    expect(payments.length).toBe(1);
    expect(payments[0].values).toMatchObject({ chargeId: null, amount: "20000.00", notes: "تأمين اشتراك قادم" });
  });

  it("يخصم الرصيد الزائد السابق (8,000) تلقائياً عند إضافة اشتراك جديد (20,000) دون تكرار الإيداع في الصندوق", async () => {
    // Customer already paid 80,000 against a 72,000 charge -> 8,000 credit sits inside the account
    state.charges = [
      {
        id: 601,
        accountId: 88,
        currencyCode: "YER",
        amount: "72000.00",
        paidAmount: "72000.00",
        discountAmount: "0.00",
        description: "اشتراك سابق",
        chargedAt: new Date("2026-09-01T09:00:00Z"),
        notes: null,
        status: "paid",
      },
    ];
    state.payments = [
      { id: 1, accountId: 88, chargeId: 601, currencyCode: "YER", amount: "72000.00" },
      { id: 2, accountId: 88, chargeId: null, currencyCode: "YER", amount: "8000.00" },
    ];

    const res = await createIndividualSubscriptionCharge(7, {
      accountId: 88,
      currencyCode: "YER",
      amount: "20000",
      chargedAt: new Date("2026-10-01T09:00:00Z"),
      description: "اشتراك شهر جديد",
    });

    expect(res.amount).toBe("20000.00");
    expect(res.paidAmount).toBe("8000.00");
    expect(res.creditApplied).toBe("8000.00");
    expect(res.status).toBe("partial");

    // Must NOT create duplicate cash movements or payment rows since the 8,000 was already deposited
    expect(state.inserts.filter(row => row.table === individualSubscriptionPayments).length).toBe(0);
    expect(state.inserts.filter(row => row.table === individualSubscriptionCashMovements).length).toBe(0);
  });

  it("يعدل مبلغ سند القبض ويعيد تسوية حالة الاشتراك ورصيد الصندوق تلقائياً", async () => {
    state.charges = [
      {
        id: 701,
        accountId: 88,
        currencyCode: "YER",
        amount: "72000.00",
        paidAmount: "72000.00",
        discountAmount: "0.00",
        description: "اشتراك همام",
        chargedAt: new Date("2026-10-01T09:00:00Z"),
        notes: null,
        status: "paid",
      },
    ];
    state.payments = [
      { id: 901, accountId: 88, chargeId: 701, currencyCode: "YER", amount: "72000.00", paymentDate: new Date("2026-10-02T10:00:00Z"), notes: null },
    ];

    const res = await updateIndividualSubscriptionPayment(7, {
      accountId: 88,
      paymentId: 901,
      amount: "50000",
      paymentDate: new Date("2026-10-03T10:00:00Z"),
      notes: "تعديل مبلغ سند القبض",
    });

    expect(res.amount).toBe("50000.00");
    expect(state.updates.some(u => u.table === individualSubscriptionPayments && u.values.amount === "50000.00")).toBe(true);
    expect(state.updates.some(u => u.table === individualSubscriptionCashMovements && u.values.amount === "50000.00")).toBe(true);
    expect(state.updates.some(u => u.table === individualSubscriptionCharges && u.values.paidAmount === "50000.00" && u.values.status === "partial")).toBe(true);
  });

  it("يحذف سند القبض ويعيد الاشتراك إلى حالة آجل ويخصم المبلغ من الصندوق", async () => {
    state.charges = [
      {
        id: 701,
        accountId: 88,
        currencyCode: "YER",
        amount: "72000.00",
        paidAmount: "72000.00",
        discountAmount: "0.00",
        description: "اشتراك همام",
        chargedAt: new Date("2026-10-01T09:00:00Z"),
        notes: null,
        status: "paid",
      },
    ];
    state.payments = [
      { id: 901, accountId: 88, chargeId: 701, currencyCode: "YER", amount: "72000.00", paymentDate: new Date("2026-10-02T10:00:00Z"), notes: null },
    ];

    const res = await deleteIndividualSubscriptionPayment(7, { accountId: 88, paymentId: 901 });
    expect(res.deletedAmount).toBe("72000.00");
    expect(state.deletes.some(d => d.table === individualSubscriptionCashMovements)).toBe(true);
    expect(state.deletes.some(d => d.table === individualSubscriptionPayments)).toBe(true);
    expect(state.updates.some(u => u.table === individualSubscriptionCharges && u.values.paidAmount === "0.00" && u.values.status === "unpaid")).toBe(true);
  });

  it("يكتشف سندات القبض القديمة المقسمة تلقائياً لدمجها في عملية واحدة دون المساس بالسندات المنفصلة", () => {
    const sameDate = new Date("2026-12-11T00:00:00Z");
    const splitTime = new Date("2026-12-11T16:40:00.100Z");
    const laterTime = new Date("2026-12-11T18:00:00.000Z");
    const groups = findLegacySplitPaymentGroups([
      { id: 210013, accountId: 88, currencyCode: "YER", amount: "16000.00", paymentDate: sameDate, notes: "مقابل 200 ريال سعودي", createdByUserId: 1, createdAt: splitTime },
      { id: 210014, accountId: 88, currencyCode: "YER", amount: "8000.00", paymentDate: sameDate, notes: "مقابل 200 ريال سعودي", createdByUserId: 1, createdAt: new Date(splitTime.getTime() + 100) },
      { id: 210015, accountId: 88, currencyCode: "YER", amount: "16000.00", paymentDate: sameDate, notes: "مقابل 200 ريال سعودي", createdByUserId: 1, createdAt: new Date(splitTime.getTime() + 200) },
      { id: 210016, accountId: 88, currencyCode: "YER", amount: "16000.00", paymentDate: sameDate, notes: "مقابل 200 ريال سعودي", createdByUserId: 1, createdAt: new Date(splitTime.getTime() + 300) },
      { id: 210017, accountId: 88, currencyCode: "YER", amount: "8000.00", paymentDate: sameDate, notes: "مقابل 200 ريال سعودي", createdByUserId: 1, createdAt: new Date(splitTime.getTime() + 400) },
      { id: 210018, accountId: 88, currencyCode: "YER", amount: "8000.00", paymentDate: sameDate, notes: "مقابل 200 ريال سعودي", createdByUserId: 1, createdAt: new Date(splitTime.getTime() + 500) },
      // Separate genuine receipt created hours later -> must NOT be merged!
      { id: 210099, accountId: 88, currencyCode: "YER", amount: "10000.00", paymentDate: sameDate, notes: "مقابل 200 ريال سعودي", createdByUserId: 1, createdAt: laterTime },
    ]);

    expect(groups.length).toBe(1);
    expect(groups[0].map(p => p.id)).toEqual([210013, 210014, 210015, 210016, 210017, 210018]);
  });
});
