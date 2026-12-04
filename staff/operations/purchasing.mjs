const fail = (message) => {
  throw Error(message);
};
const validDate = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const integer = (value, min = 0, max = 99999999999) =>
  Number.isSafeInteger(value) && value >= min && value <= max;
const text = (value, max, empty = false) =>
  typeof value === "string" && value.length <= max && (empty || !!value.trim());
const identifier = (value) =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);

export const emptyPurchasing = () => ({
  version: 1,
  products: [],
  orders: [],
  stockChanges: [],
  carryovers: [],
});
export const purchaseExpenseId = (id) => "purchase:" + id;
export const lineUnits = (line) =>
  line.quantity * (line.unit === "each" ? 1 : line.packSize);
export const stockUnitLabel = (product) =>
  product?.stockUnit === "box" ? "박스" : "개";
export function orderQuantityLabel(order, products) {
  if (order.lines.some((line) => line.unit !== "each" && !line.packSize))
    return "입수 확인 필요";
  const totals = { each: 0, box: 0 };
  for (const line of order.lines)
    totals[
      products.get(line.productId)?.stockUnit === "box" ? "box" : "each"
    ] += lineUnits(line);
  return [
    totals.each ? totals.each.toLocaleString("ko-KR") + "개" : "",
    totals.box ? totals.box.toLocaleString("ko-KR") + "박스" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export const orderAmount = (order) =>
  order.lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
export function receiptStatus(order) {
  if (order.status === "cancelled") return "취소";
  if (order.lines.some((line) => line.unit !== "each" && !line.packSize))
    return "입수 확인 필요";
  const received = order.lines.reduce((sum, line) => sum + line.received, 0);
  if (!received) return "입고 대기";
  return order.lines.every((line) => line.received === lineUnits(line))
    ? "입고 완료"
    : "일부 입고";
}
export function inventoryRows(purchasing) {
  const totals = new Map(
    purchasing.products.map((product) => [
      product.id,
      { received: 0, quantity: 0, pending: 0, counted: false },
    ]),
  );
  for (const order of purchasing.orders) {
    if (order.status === "cancelled") continue;
    for (const line of order.lines) {
      const total = totals.get(line.productId);
      if (!total) continue;
      total.received += line.received;
      total.quantity += line.received;
      total.pending += lineUnits(line) - line.received;
      if (line.unit !== "each" && !line.packSize)
        total.pendingPacks = (total.pendingPacks || 0) + line.quantity;
    }
  }
  for (const change of purchasing.stockChanges) {
    const total = totals.get(change.productId);
    if (!total) continue;
    total.quantity += change.delta;
    if (change.kind === "count") total.counted = true;
  }
  return purchasing.products.map((product) => {
    const total = totals.get(product.id);
    return {
      ...product,
      ...total,
      low: total.counted && total.quantity <= product.minStock,
    };
  });
}

export function validatePurchasing(input, previous = null) {
  if (
    !input ||
    input.version !== 1 ||
    !Array.isArray(input.products) ||
    input.products.length > 2000 ||
    !Array.isArray(input.orders) ||
    input.orders.length > 5000 ||
    !Array.isArray(input.stockChanges) ||
    input.stockChanges.length > 20000
  )
    fail("발주·재고 자료 형식을 확인해 주세요.");
  const ids = new Set();
  const unique = (id) => {
    if (!identifier(id) || ids.has(id))
      fail("발주·재고 기록 번호가 중복되거나 올바르지 않습니다.");
    ids.add(id);
  };
  const products = input.products.map((product) => {
    unique(product.id);
    const stockUnit =
      product.stockUnit ??
      previous?.products.find((row) => row.id === product.id)?.stockUnit ??
      "each";
    if (
      !text(product.name, 200) ||
      !["liquor", "beverage", "supplies"].includes(product.kind ?? "liquor") ||
      !text(product.spec, 40, true) ||
      !integer(product.packSize, 0, 1000) ||
      !["each", "box"].includes(stockUnit) ||
      (stockUnit === "box" && product.packSize !== 1) ||
      !integer(product.minStock, 0, 1000000)
    )
      fail("품목명·규격·박스 입수·최소 재고를 확인해 주세요.");
    return {
      id: product.id,
      name: product.name.trim(),
      kind: product.kind ?? "liquor",
      stockUnit,
      spec: product.spec.trim(),
      packSize: product.packSize,
      minStock: product.minStock,
    };
  });
  const productIds = new Set(products.map((product) => product.id));
  const orders = input.orders.map((order) => {
    unique(order.id);
    if (
      !validDate(order.date) ||
      !["liquor", "beverage"].includes(order.kind ?? "liquor") ||
      !text(order.supplier, 60) ||
      !text(order.note, 500, true) ||
      !["active", "cancelled"].includes(order.status) ||
      !["card", "cash", "bank", "other"].includes(order.method) ||
      !Array.isArray(order.lines) ||
      !order.lines.length ||
      order.lines.length > 150
    )
      fail("발주일·거래처·품목을 확인해 주세요.");
    const lines = order.lines.map((line) => {
      unique(line.id);
      if (
        !productIds.has(line.productId) ||
        !integer(line.quantity, 1, 1000000) ||
        !["each", "box", "pack"].includes(line.unit) ||
        !integer(line.packSize, line.unit === "each" ? 1 : 0, 1000) ||
        !integer(line.unitPrice, 0) ||
        !integer(line.received, 0, lineUnits(line)) ||
        !integer(line.quantity * line.unitPrice)
      )
        fail("발주 수량·단가·입고 수량을 확인해 주세요.");
      if (
        products.find((product) => product.id === line.productId)?.stockUnit ===
          "box" &&
        (line.unit !== "box" || line.packSize !== 1)
      )
        fail("박스 기준 품목은 박스 수량과 박스 단가로 입력해 주세요.");
      return {
        id: line.id,
        productId: line.productId,
        quantity: line.quantity,
        unit: line.unit,
        packSize: line.packSize,
        unitPrice: line.unitPrice,
        received: line.received,
      };
    });
    const clean = {
      id: order.id,
      kind: order.kind ?? "liquor",
      date: order.date,
      supplier: order.supplier.trim(),
      note: order.note,
      status: order.status,
      method: order.method,
      lines,
    };
    if (!integer(orderAmount(clean), 1))
      fail("발주 합계는 1원 이상이어야 합니다.");
    if (clean.status === "cancelled" && lines.some((line) => line.received))
      fail("입고된 발주는 취소할 수 없습니다. 재고 수량을 확인해 주세요.");
    return clean;
  });
  const stockChanges = input.stockChanges.map((change) => {
    unique(change.id);
    if (
      !productIds.has(change.productId) ||
      !validDate(change.date) ||
      !["count", "use"].includes(change.kind) ||
      !integer(change.delta, -1000000000, 1000000000) ||
      !text(change.note, 200, true) ||
      (change.kind === "use" && change.delta >= 0)
    )
      fail("재고 수량·사용 내역을 확인해 주세요.");
    return {
      id: change.id,
      productId: change.productId,
      date: change.date,
      kind: change.kind,
      delta: change.delta,
      note: change.note,
    };
  });
  const held =
    input.carryovers === undefined
      ? previous?.carryovers || []
      : input.carryovers;
  if (!Array.isArray(held) || held.length > 1000)
    fail("보류 미수 목록을 확인해 주세요.");
  const carryovers = held.map((row) => {
    unique(row.id);
    if (
      !validDate(row.date) ||
      !text(row.supplier, 100) ||
      !integer(row.amount, 0) ||
      !text(row.note, 300, true)
    )
      fail("보류 미수의 거래처·금액·기준일을 확인해 주세요.");
    return {
      id: row.id,
      date: row.date,
      supplier: row.supplier.trim(),
      amount: row.amount,
      note: row.note,
    };
  });
  const clean = { version: 1, products, orders, stockChanges, carryovers };
  if (previous) {
    for (const product of products) {
      const old = previous.products.find((row) => row.id === product.id);
      if (!old || (old.stockUnit || "each") === product.stockUnit) continue;
      if (
        previous.stockChanges.some(
          (change) => change.productId === product.id && change.delta !== 0,
        ) ||
        previous.orders.some((order) =>
          order.lines.some(
            (line) => line.productId === product.id && line.received > 0,
          ),
        )
      )
        fail(
          "입고·사용 이력이 있는 품목의 재고 기준 단위는 바꿀 수 없습니다. 기존 수량을 먼저 확인해 주세요.",
        );
    }
    for (const row of previous.carryovers || [])
      if (
        JSON.stringify(carryovers.find((next) => next.id === row.id)) !==
        JSON.stringify(row)
      )
        fail("보류 미수 내역은 보관 대상입니다. 기존 내역을 확인해 주세요.");
    for (const old of previous.orders) {
      const next = orders.find((order) => order.id === old.id);
      if (!next) fail("등록된 발주는 취소 기능으로 처리해 주세요.");
      if (
        old.status === "cancelled" &&
        JSON.stringify(old) !== JSON.stringify(next)
      )
        fail("취소된 발주를 변경할 수 없습니다.");
      for (const line of old.lines) {
        if (!line.received) continue;
        const updated = next.lines.find(
          (candidate) => candidate.id === line.id,
        );
        if (
          !updated ||
          updated.productId !== line.productId ||
          updated.unit !== line.unit ||
          updated.packSize !== line.packSize ||
          updated.received < line.received
        )
          fail(
            "입고된 품목과 입고 이력은 유지해야 합니다. 수량 차이는 재고 실사로 조정해 주세요.",
          );
      }
    }
    const changes = new Map(stockChanges.map((change) => [change.id, change]));
    for (const old of previous.stockChanges)
      if (JSON.stringify(changes.get(old.id)) !== JSON.stringify(old))
        fail("재고 이력을 변경할 수 없습니다. 실사 수량을 새로 입력해 주세요.");
  }
  if (
    inventoryRows(clean).some(
      (product) =>
        product.quantity < 0 ||
        (!product.counted &&
          stockChanges.some(
            (change) =>
              change.productId === product.id && change.kind === "use",
          )),
    )
  )
    fail("실사 재고를 입력한 뒤 현재 수량 안에서 사용량을 기록해 주세요.");
  return clean;
}

// The supplier statement stays in purchaseLedger. Only explicit new orders create expenses.
// Called inside the existing revisioned operations save, so orders and expenses commit together.
export function syncPurchaseExpenses(state, previous = null) {
  if (state.purchasing === undefined && previous?.purchasing === undefined)
    return;
  const purchasing = validatePurchasing(
    state.purchasing === undefined ? previous?.purchasing : state.purchasing,
    previous?.purchasing,
  );
  state.purchasing = purchasing;
  const entries = new Map(state.entries.map((entry) => [entry.id, entry]));
  const oldOrders = new Map(
    (previous?.purchasing?.orders || []).map((order) => [order.id, order]),
  );
  const oldEntries = new Map(
    (previous?.entries || []).map((entry) => [entry.id, entry]),
  );
  for (const order of purchasing.orders) {
    const id = purchaseExpenseId(order.id),
      oldOrder = oldOrders.get(order.id),
      oldEntry = oldEntries.get(id),
      entry = entries.get(id);
    const paid = (entry?.payments || oldEntry?.payments || []).reduce(
      (sum, payment) => sum + payment.amount,
      0,
    );
    if (order.status === "cancelled") {
      if (paid || oldEntry?.receipts?.length)
        fail(
          "지급 내역·영수증이 연결된 발주입니다. 연결 내역을 먼저 확인해 주세요.",
        );
      entries.delete(id);
      continue;
    }
    const amount = orderAmount(order);
    if (paid > amount)
      fail(
        "발주액이 이미 지급한 금액보다 작습니다. 지급 내역을 먼저 확인해 주세요.",
      );
    if (oldEntry && !entry)
      fail("발주에 연결된 지출입니다. 발주·재고에서 취소해 주세요.");
    const fields = (value) =>
      JSON.stringify([
        value.date,
        value.supplier,
        value.method,
        value.kind,
        orderAmount(value),
      ]);
    const orderChanged = !oldOrder || fields(oldOrder) !== fields(order);
    if (
      !orderChanged &&
      entry &&
      (entry.amount !== amount ||
        entry.businessDate !== order.date ||
        entry.partner !== order.supplier ||
        entry.method !== order.method ||
        entry.type !== "expense")
    )
      fail(
        "발주에 연결된 지출의 금액·날짜·거래처·결제수단은 발주·재고에서 수정해 주세요.",
      );
    if (
      !oldEntry &&
      entry &&
      (entry.purchaseOrderId !== order.id || entry.type !== "expense")
    )
      fail("발주 지출 번호가 기존 거래와 겹칩니다. 다시 등록해 주세요.");
    const first = purchasing.products.find(
      (product) => product.id === order.lines[0].productId,
    );
    entries.set(id, {
      ...entry,
      id,
      type: "expense",
      purchaseOrderId: order.id,
      title:
        entry?.title ||
        (
          (order.kind === "beverage" ? "음료 발주 · " : "주류 발주 · ") +
          first.name +
          (order.lines.length > 1
            ? " 외 " + (order.lines.length - 1) + "품목"
            : "")
        ).slice(0, 100),
      businessDate: order.date,
      category: order.kind === "beverage" ? "음료 매입" : "주류 매입",
      partner: order.supplier,
      amount,
      method: order.method,
      note: entry?.note ?? order.note,
      payments: entry?.payments || [],
    });
  }
  for (const entry of entries.values())
    if (
      entry.purchaseOrderId &&
      !purchasing.orders.some(
        (order) =>
          order.id === entry.purchaseOrderId &&
          order.status === "active" &&
          purchaseExpenseId(order.id) === entry.id,
      )
    )
      fail("연결된 발주를 확인해 주세요.");
  state.entries = [...entries.values()];
}
