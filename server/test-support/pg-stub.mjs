import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";

const fixture = JSON.parse(process.env.FISHROOM_TEST_DATABASE_FIXTURE_JSON || "{}");
let state = fixture.state && typeof fixture.state === "object" ? fixture.state : {};
let revision = String(fixture.revision ?? "1");
const persistWrites = process.env.FISHROOM_TEST_PERSIST_WRITES === "1";
let writeLock = Promise.resolve();
let serviceOwners = new Map();
let miniMemberships = fixture.miniMemberships ?? (state.customers ?? []).map(({ id }) => ({ customerId: id }));
let failStatusHistoryWrite = fixture.failStatusHistoryWrite === true;
let failNewCustomerEvidenceWrite = fixture.failNewCustomerEvidenceWrite === true;
// Test-only IPC reads the committed backing store, bypassing response redaction
// without inventing a debug HTTP route in the application.
if (persistWrites && typeof process.send === "function") process.on("message", (message) => {
  if (message?.type === "fishroom-test-memberships") {
    miniMemberships = message.memberships;
    process.send({ type: "fishroom-test-memberships-updated", requestId: message.requestId });
  }
  if (message?.type === "fishroom-test-state-read") process.send({ type: "fishroom-test-state", requestId: message.requestId, state, revision });
  // Simulate account changes in another session without exposing a production debug API.
  if (message?.type === "fishroom-test-personnel-patch") {
    state.personnel = (state.personnel ?? []).map((person) => person.id === message.personnelId ? { ...person, ...message.patch } : person);
    revision = String(Number(revision) + 1);
    process.send({ type: "fishroom-test-personnel-patched", requestId: message.requestId });
  }
  // Model a pre-upgrade row after startup migrations have already run.
  if (message?.type === "fishroom-test-legacy-daily-insert") {
    state.logs = [...(state.logs ?? []), message.log];
    state.bioRecords = [...(state.bioRecords ?? []), ...(message.bioRecords ?? [])];
    revision = String(Number(revision) + 1);
    process.send({ type: "fishroom-test-legacy-daily-inserted", requestId: message.requestId });
  }
});
const settlements = Array.isArray(fixture.platformSettlements)
  ? fixture.platformSettlements
  : [];
let paymentStatements = structuredClone(fixture.paymentStatements ?? []);
let statementImportBatches = structuredClone(fixture.statementImportBatches ?? []);

function result(rows = [], rowCount = rows.length) {
  return { rows, rowCount };
}

function catalogPickerPreviewRows(values = []) {
  const stockIds = new Set(Array.isArray(values[1]) ? values[1] : []);
  const records = Array.isArray(state.bioRecords) ? state.bioRecords : [];
  const rows = [];
  for (const [recordPosition, record] of records.entries()) {
    if (!stockIds.has(record.stockItemId)) continue;
    for (const kind of ["photos", "videos"]) {
      const media = Array.isArray(record[kind]) ? record[kind] : [];
      for (const [mediaPosition, url] of media.entries()) {
        const value = String(url ?? "");
        if (value.length < 1 || value.length > 4096 || !/^(\/uploads\/|https?:\/\/)/.test(value) ||
            /(personnel-private|\/api\/|\.\.|%2e|%2f|%5c|video-derived)/i.test(value)) continue;
        const pattern = kind === "photos" ? /\.(jpe?g|png|webp|gif|heic|heif)([?#].*)?$/i : /\.(mp4|mov|m4v|webm|3gp|3g2)([?#].*)?$/i;
        if (!pattern.test(value)) continue;
        rows.push({ stock_item_id: record.stockItemId, kind, picker_preview_url: value,
          recordedAt: String(record.date ?? ""), recordPosition, mediaPosition });
      }
    }
  }
  rows.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt) || b.recordPosition - a.recordPosition || b.mediaPosition - a.mediaPosition);
  const selected = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.stock_item_id, row.kind]);
    if (!selected.has(key)) selected.set(key, { stock_item_id: row.stock_item_id, kind: row.kind, picker_preview_url: row.picker_preview_url });
  }
  return [...selected.values()];
}

function publicBioProjectionRow(sql, values = []) {
  if (!/\bcandidate_stock\s+AS\s+MATERIALIZED\b/i.test(sql)) return null;
  const targetId = String(values[1] ?? "").trim();
  const targetRows = (Array.isArray(state.stock) ? state.stock : [])
    .filter((item) => String(item?.id ?? "").trim() === targetId);
  const targetProductId = targetRows.length === 1 ? String(targetRows[0]?.productId ?? "").trim() : "";
  const stock = (Array.isArray(state.stock) ? state.stock : [])
    .filter((item) => targetProductId && String(item?.productId ?? "").trim() === targetProductId);
  const stockIds = new Set(stock.map((item) => String(item?.id ?? "").trim()).filter(Boolean));
  const products = (Array.isArray(state.products) ? state.products : [])
    .filter((item) => String(item?.id ?? "").trim() === targetProductId);
  const speciesId = products.length === 1 ? String(products[0]?.speciesId ?? "").trim() : "";
  const species = (Array.isArray(state.species) ? state.species : [])
    .filter((item) => String(item?.id ?? "").trim() === speciesId);
  const subTankIds = new Set(stock.map((item) => String(item?.subTankId ?? "").trim()).filter(Boolean));
  const tankGroups = (Array.isArray(state.tankGroups) ? state.tankGroups : [])
    .filter((group) => (Array.isArray(group?.subTanks) ? group.subTanks : [])
      .some((tank) => subTankIds.has(String(tank?.id ?? "").trim())));
  const orders = (Array.isArray(state.orders) ? state.orders : [])
    .filter((order) => (Array.isArray(order?.items) ? order.items : [])
      .some((item) => stockIds.has(String(item?.stockItemId ?? "").trim())));
  const orderIds = new Set(orders.map((order) => String(order?.id ?? "").trim()).filter(Boolean));
  const shipments = (Array.isArray(state.shipments) ? state.shipments : [])
    .filter((shipment) =>
      orderIds.has(String(shipment?.orderId ?? "").trim()) ||
      (Array.isArray(shipment?.itemStockIds) ? shipment.itemStockIds : [])
        .some((id) => stockIds.has(String(id ?? "").trim()))
    );
  const bioRecords = (Array.isArray(state.bioRecords) ? state.bioRecords : [])
    .filter((record) => {
      const recordStockId = String(record?.stockItemId ?? "").trim();
      return recordStockId === targetId || (
        stockIds.has(recordStockId) &&
        ((Array.isArray(record?.photos) && record.photos.length > 0) ||
          (Array.isArray(record?.videos) && record.videos.length > 0))
      );
    });
  return {
    version: revision,
    sites: Array.isArray(state.sites) ? state.sites : [],
    species_category_major_map: state.speciesCategoryMajorMap ?? {},
    public_catalog_policy: state.publicCatalogPolicy ?? {},
    tank_groups: tankGroups,
    products,
    species,
    orders,
    shipments,
    stock_item_count: targetRows.length,
    stock,
    bio_records: bioRecords,
  };
}

function purchaseBatchProjectionRow(sql, values = []) {
  if (!/\bcandidate_ids\s+AS\s+MATERIALIZED\b/i.test(sql)) return null;
  const list = (value) => Array.isArray(value) ? value : [];
  const isOrderDetail = /\brequested_orders\s+AS\s+MATERIALIZED\b/i.test(sql);
  const batchId = String(values[1] ?? "");
  const fishId = String(values[2] ?? "");
  const changes = list(state.approvalRequests).filter((request) => request.status === "approved")
    .flatMap((request) => list(request.stockDetails?.items).map((change) => ({ request, change })))
    .filter(({ change }) => change.before?.batchId === batchId || change.after?.batchId === batchId);
  const candidateIds = new Set([
    ...list(state.stock).filter((item) => item.batchId === batchId).map((item) => item.id),
    ...changes.map(({ change }) => change.stockItemId),
    ...list(state.orders).flatMap((order) => list(order.items).filter((item) => item.batchId === batchId).map((item) => item.stockItemId)),
  ]);
  const shipments = list(state.shipments).filter((shipment) =>
    list(shipment.itemStockIds).some((id) => candidateIds.has(id)) ||
    list(shipment.damageReplacements).some((relation) => candidateIds.has(relation.originalStockItemId) || candidateIds.has(relation.replacementStockItemId))
  );
  const orderIds = new Set(shipments.map((shipment) => shipment.orderId));
  const records = (rows, mediaKeys) => list(rows)
    .filter((row) => candidateIds.has(row.stockItemId) && (!fishId || row.stockItemId === fishId))
    .map((row) => fishId ? row : Object.fromEntries(Object.entries(row).filter(([key]) => !mediaKeys.includes(key))));
  const row = {
    version: revision,
    sites: list(state.sites), tank_groups: list(state.tankGroups), products: list(state.products), species: list(state.species),
    batches: list(state.batches).filter((batch) => batch.id === batchId),
    stock: list(state.stock).filter((item) => candidateIds.has(item.id)),
    orders: list(state.orders).filter((order) => orderIds.has(order.id) || list(order.items).some((item) => candidateIds.has(item.stockItemId))),
    shipments,
    bio_records: records(state.bioRecords, ["photos", "videos"]),
    loss_records: records(state.lossRecords, ["proofPhotos"]),
    approval_requests: changes.map(({ request, change }) => ({
      id: request.id, status: request.status, siteId: request.siteId, resolvedAt: request.resolvedAt,
      resolvedBy: request.resolvedBy, resolvedByName: request.resolvedByName, stockDetails: { items: [change] },
    })),
  };
  if (isOrderDetail) {
    row.order_id_count = list(state.orders).filter((order) => order.id === fishId).length;
    const visibleSites = new Set(list(values[3]));
    row.orders = row.orders.filter((order) => order.id === fishId && visibleSites.has(String(order.siteId || "nanjing")));
    const requestedOrderIds = new Set(row.orders.map((order) => order.id));
    row.shipments = list(state.shipments).filter((shipment) => requestedOrderIds.has(shipment.orderId));
    const customerIds = new Set(row.orders.map((order) => order.customerId));
    row.customers = list(state.customers).filter((customer) => customerIds.has(customer.id)).map(({ id, name }) => ({ id, name }));
    delete row.bio_records;
    delete row.loss_records;
  }
  return row;
}

function appStateRow(sql, values = []) {
  if (/\bAS visible_timeline\b/.test(sql) && revision === values[2]) {
    return { version: revision, visible_timeline: (state.bioRecords ?? [])
      .filter(record => record.stockItemId === values[1] && record.publicHidden !== true) };
  }
  const purchaseBatchRow = purchaseBatchProjectionRow(sql, values);
  if (purchaseBatchRow) return purchaseBatchRow;
  const publicBioRow = publicBioProjectionRow(sql, values);
  if (publicBioRow) return publicBioRow;
  const row = {};
  if (/\bAS matching_water_records\b|\border_target\.matching_orders\b/.test(sql)) {
    row.sites = state.sites;
    row.personnel = state.personnel;
    row.tank_groups = state.tankGroups;
    if (/\bAS matching_water_records\b/.test(sql)) {
      row.system_settings = state.systemSettings;
      row.water_index = state.waterQualityRecords?.findIndex(record => String(record.id ?? "").trim() === values[1]);
    } else {
      const stockId = values[1];
      row.stock_index = state.stock?.findIndex(item => item.id === stockId);
      row.bio_index = (state.bioRecords ?? []).findIndex(record => record.id === values[2]);
      row.orders = values[3] ? (state.orders ?? []).filter(order => order.status !== "cancelled" &&
        (order.items ?? []).some(item => item.stockItemId === stockId && !String(item.inventoryRemovedAt ?? "").trim())) : [];
      if (values[4] && row.orders.length) row.notifications = state.notifications;
    }
  }
  if (/\bAS matching_logs\b/.test(sql)) row.matching_logs = (state.logs ?? []).filter(log => log.id === values[1]);
  if (/\bAS target_stock\b/.test(sql) && /\bAS existing_bio_records\b/.test(sql)) {
    const out = new Set((state.shipments ?? []).filter(shipment => shipment.status !== "preparing").flatMap(shipment => shipment.itemStockIds ?? []));
    for (const order of state.orders ?? []) if (order.status === "completed") for (const item of order.items ?? []) if (!item.inventoryRemovedAt) out.add(item.stockItemId);
    row.target_stock = (state.stock ?? []).filter(item => values[2] ? values[3].includes(item.id) || values[5] && (state.bioRecords ?? []).some(record => record.sourceType === "dailyLog" && record.sourceLogId === values[1] && record.stockItemId === item.id) : values[4].includes(item.subTankId) && !item.lost && item.tankTransfer?.status !== "in_transit" && !String(item.offTankTreatment?.id ?? "").trim() && !out.has(item.id));
    row.existing_bio_records = (state.bioRecords ?? []).filter(record => record.sourceType === "dailyLog" && record.sourceLogId === values[1]);
  }
  if (/\bAS stock_id_counts\b/.test(sql)) {
    row.stock_id_counts = Object.fromEntries((values[1] ?? []).map(id => [id, (state.stock ?? []).filter(item => item.id === id).length]));
    row.global_bio_records = (state.bioRecords ?? []).filter(record => values[2].includes(record.id));
  }
  if (/\bAS transfer_orders\b/.test(sql)) {
    row.transfer_orders = (state.orders ?? []).filter((item) => item.id === values[1]);
    row.transfer_shipments = (state.shipments ?? []).map(({ status, itemStockIds }) => ({ status, itemStockIds }));
  }
  if (/\bAS transfer_records\b/.test(sql)) {
    row.transfer_records = (state.bioRecords ?? [])
      .filter((record) => ["stockTransferReceived", "stockTransferDispatched", "stockTransferDispatchCancelled"].includes(record.sourceType))
      .filter((record) => String(record.cancelledAt ?? record.dispatchedAt ?? record.receivedAt ?? "") >= String(values[1] ?? ""))
      .map(({ photos, videos, text, ...record }) => record);
  }
  if (/\bstock_target\.stock_item_count\b/.test(sql) || /\btarget_stock\s+AS\s+MATERIALIZED\b/.test(sql) || /AS fish\(item\) WHERE item ->> 'id' = \$2/.test(sql)) {
    const list = (value) => Array.isArray(value) ? value : [];
    const stockId = String(values[1] ?? "");
    const matches = list(state.stock).filter((item) => String(item.id).trim() === stockId);
    const item = matches[0] ?? null;
    const shipped = list(state.shipments).some((shipment) => shipment.status !== "preparing" && list(shipment.itemStockIds).includes(stockId));
    const ordered = (statuses) => list(state.orders).some((order) => statuses(order.status) && list(order.items).some((line) => line.stockItemId === stockId && !String(line.inventoryRemovedAt ?? "").trim()));
    row.stock_item_count = matches.length;
    row.stock_item = item;
    if (/\bAS\s+status_history_records\b/i.test(sql)) {
      const records = list(state.stockStatusHistory).map((record, index) => ({ record, index }))
        .filter(({ record }) => record.stockItemId === stockId && (!values[4] || record.eventType === values[4]))
        .sort((a, b) => String(b.record.changedAt).localeCompare(String(a.record.changedAt)) || b.index - a.index);
      row.history_total = records.length;
      row.status_history_records = records.slice(Number(values[3]), Number(values[3]) + Number(values[2])).map(({ record }) => record);
    }
    row.bio_records = list(state.bioRecords).filter((record) => /\btarget_stock\s+AS\s+MATERIALIZED\b/.test(sql)
      ? record.stockItemId === stockId : record.id === String(values[2] ?? ""));
    if (/\bAS\s+stock_is_out\b/i.test(sql)) row.stock_is_out = Boolean(values[3]) && (shipped || ordered((status) => status === "completed"));
    if (/\bAS\s+stock_price_protected\b/i.test(sql)) row.stock_price_protected = ordered((status) => status !== "cancelled");
    if (/\bAS\s+stock_product\b/i.test(sql)) row.stock_product = list(state.products).find((product) => product.id === item?.productId) ?? null;
  }
  if (/\bAS\s+matching_water_records\b/i.test(sql)) row.matching_water_records = (state.waterQualityRecords ?? []).filter(record => String(record.id ?? "").trim() === String(values[1]));
  if (/\bAS arrival_batches\b/.test(sql)) {
    row.arrival_batches = (state.batches ?? []).filter(batch => batch.id === values[1]);
    row.arrival_stock = (state.stock ?? []).filter(item => item.batchId === values[1]);
  }
  if (/\bAS purchase_batch_stock\b/.test(sql)) row.purchase_batch_stock = (state.stock ?? [])
    .filter(item => String(item.batchId ?? "") === String(values[1]))
    .map(({ id, batchId, inDate }) => ({ id, batchId, inDate }));
  if (/\bAS loss_mutation_logs\b/.test(sql)) row.loss_mutation_logs = (state.operationLogs ?? []).filter(record => record.operator === values[1] && record.clientMutationId === values[2]);
  if (/\bAS loss_matching_records\b/.test(sql)) row.loss_matching_records = (state.lossRecords ?? []).filter(record => values[3].includes(record.stockItemId));
  if (/\bAS loss_linked_bio_records\b/.test(sql)) row.loss_linked_bio_records = (state.bioRecords ?? []).filter(record => values[1].includes(record.id));
  if (/\bAS loss_reason_targets\b/.test(sql)) row.loss_reason_targets = (state.lossRecords ?? []).map((record,index)=>({record,index})).filter(item=>item.record.id===values[1]);
  if (/\bAS loss_reason_stock\b/.test(sql)) row.loss_reason_stock = (state.stock ?? []).map((record,index)=>({record,index})).filter(item=>item.record.id===values[1]);
  if (/\bAS loss_reason_bio\b/.test(sql)) row.loss_reason_bio = (state.bioRecords ?? []).map((record,index)=>({record,index})).filter(item=>values[2] && item.record.id===values[2]);
  if (/\bAS loss_reason_count\b/.test(sql)) row.loss_reason_count = (state.lossRecords ?? []).filter(record=>record.stockItemId===values[1]).length;
  for (const [alias, key, time] of [["legacy_room_logs", "logs", "date"], ["legacy_room_water_records", "waterQualityRecords", "measuredAt"]]) {
    if (!sql.includes(`AS ${alias}`)) continue;
    row[alias] = (state[key] ?? []).filter(record => record.tankGroupId === values[1] && (record.siteId || values[3]) === values[2])
      .sort((a, b) => String(b[time] ?? "").localeCompare(String(a[time] ?? "")) || String(b.id).localeCompare(String(a.id))).slice(0, values[4]);
  }
  if (/\bSELECT\s+data(?:, revision::text AS version)?\s+FROM\s+app_state\b/i.test(sql)) row.data = state;
  if (sql.includes("SELECT data - 'bioRecords' AS data,")) {
    row.data = { ...state };
    delete row.data.bioRecords;
  }
  if (/\bSELECT\s+jsonb_build_object\([\s\S]*?\)\s+AS\s+data\s+FROM\s+app_state\b/i.test(sql)) {
    row.data = Object.fromEntries([...sql.matchAll(/'([A-Za-z]+)',\s*COALESCE\(data\s*->\s*'\1'/g)]
      .map((match) => [match[1], state[match[1]] ?? []]));
  }
  if (/\brevision::text\s+AS\s+version\b/i.test(sql)) row.version = revision;
  const projection = sql.match(/jsonb_to_record\(data\) AS fields\(([^)]+)\)/);
  if (projection) for (const [, key] of projection[1].matchAll(/"(\w+)" jsonb/g)) {
    row[key] = state[key] ?? null;
  }
  // The general state/slice route quotes camelCase aliases, unlike compact
  // endpoints that use unquoted snake_case projections below.
  for (const match of sql.matchAll(/data\s*->\s*'([A-Za-z][A-Za-z0-9_]*)'\s+AS\s+"([A-Za-z][A-Za-z0-9_]*)"/gi)) {
    row[match[2]] = state[match[1]] ?? null;
  }
  for (const [stateKey, alias] of [
    ["personnel", "personnel"],
    ["notifications", "notifications"],
    ["sites", "sites"],
    ["species", "species"],
    ["speciesCategories", "species_categories"],
    ["tankGroups", "tank_groups"],
    ["batches", "batches"],
    ["products", "products"],
    ["stock", "stock"],
    ["orders", "orders"],
    ["shipments", "shipments"],
    ["bioRecords", "bio_records"],
    ["logs", "logs"],
    ["lossRecords", "loss_records"],
    ["customers", "customers"],
  ]) {
    const projection = new RegExp(`data\\s*->\\s*'${stateKey}'\\s+AS\\s+${alias}\\b`, "i");
    if (projection.test(sql)) row[alias] = Array.isArray(state[stateKey]) ? state[stateKey] : [];
  }
  for (const [stateKey, alias] of [
    ["speciesCategoryMajorMap", "species_category_major_map"],
    ["publicCatalogPolicy", "public_catalog_policy"],
    ["systemSettings", "system_settings"],
  ]) {
    const projection = new RegExp(`data\\s*->\\s*'${stateKey}'\\s+AS\\s+${alias}\\b`, "i");
    if (projection.test(sql)) row[alias] = state[stateKey] && typeof state[stateKey] === "object"
      ? state[stateKey]
      : {};
  }
  if (/\bAS\s+bio_records\b/i.test(sql) && row.bio_records === undefined) {
    row.bio_records = (Array.isArray(state.bioRecords) ? state.bioRecords : []).filter((record) =>
      (Array.isArray(record?.photos) && record.photos.length > 0) ||
      (Array.isArray(record?.videos) && record.videos.length > 0)
    );
  }
  if (/\bAS\s+specimen_history_digests\b/i.test(sql)) {
    const histories = Map.groupBy(state.bioRecords || [], (record) => record.stockItemId);
    row.specimen_history_digests = Object.fromEntries([...histories].map(([id, records]) => [id,
      records.some((record) => !record.id) || new Set(records.map((record) => record.id)).size !== records.length
        ? null
        : createHash("sha256").update(JSON.stringify(records.map(({ id, stockItemId, ...content }) =>
          JSON.stringify(content, Object.keys(content).sort())
        ).sort())).digest("hex"),
    ]));
  }
  if (/\bAS\s+public_batch_arrivals\b/i.test(sql)) {
    row.public_batch_arrivals = (Array.isArray(state.batches) ? state.batches : []).map(batch => ({
      id: batch.id ?? null, arrivalDate: batch.arrivalDate ?? null, publicArrivalDate: batch.publicArrivalDate ?? null,
      publicArrivalOverrides: batch.publicArrivalOverrides ?? null,
    }));
  }
  return row;
}

function aggregatedSettlementRows(sql, values = []) {
  const requestedStateId = String(values[0] ?? "");
  const requestedSiteId = String(values[1] ?? "");
  const filtersState = /\bstate_id\s*=\s*\$1\b/i.test(sql);
  const filtersSite = /\bsite_id\s*=\s*\$2\b/i.test(sql);
  const filtersSites = /\bsite_id\s*=\s*ANY\(\$2::text\[\]\)/i.test(sql);
  const groupBySite = /\bGROUP\s+BY\s+external_order_no\s*,\s*site_id\b/i.test(sql);
  const filtersPlatform = /\bplatform\s*=\s*'douyin'\b/i.test(sql);
  const grouped = new Map();

  for (const row of settlements) {
    if (filtersState && String(row?.state_id ?? "") !== requestedStateId) continue;
    if (filtersSite && String(row?.site_id ?? "") !== requestedSiteId) continue;
    if (filtersSites && !values[1]?.includes(row?.site_id)) continue;
    if (filtersPlatform && String(row?.platform ?? "") !== "douyin") continue;
    const externalOrderNo = String(row?.external_order_no ?? "");
    const key = groupBySite ? JSON.stringify([externalOrderNo, row.site_id]) : externalOrderNo;
    const current = grouped.get(key) ?? { externalOrderNo, siteId: row.site_id, income: 0, rowCount: 0 };
    const income = typeof row?.data?.incomeTotal === "number" && Number.isFinite(row.data.incomeTotal)
      ? row.data.incomeTotal
      : 0;
    current.income += income;
    current.rowCount += 1;
    grouped.set(key, current);
  }

  return [...grouped.values()].map((aggregate) => ({
    external_order_no: aggregate.externalOrderNo,
    ...(groupBySite ? { site_id: aggregate.siteId } : {}),
    row_count: aggregate.rowCount,
    income_total: String(aggregate.income),
  }));
}

function runQuery(query, values = []) {
  const sql = String(query?.text ?? query ?? "");
  if (/^\s*UPDATE app_stock_transfer_photos p SET slip_no/i.test(sql)) {
    const ids = values[2].filter(id => /^tphoto_0{24}[a-f0-9]{8}$/.test(id));
    return result([], new Set(ids).size);
  }
  if (/^\s*UPDATE app_stock_transfer_slips s SET outcomes/i.test(sql)) {
    return result([], JSON.parse(values[1]).length);
  }
  if (/^\s*SELECT\b[\s\S]*FROM mini_memberships m JOIN mini_customers/i.test(sql)) {
    const [scope, ids, app] = values;
    const row = miniMemberships.find(member => (member.stateId ?? "main") === scope &&
      (member.status ?? "active") === "active" && (app === null || (member.appId ?? "wx0000000000000001") === app) &&
      (Array.isArray(ids) ? ids : [ids]).includes(member.customerId));
    return result(row ? [{ mini_customer_id: row.id ?? row.customerId, existing_customer: row.existingCustomer,
      previous_profiles: row.previousProfiles ?? {} }] : []);
  }

  // These two small tables model the real statement import/link transaction in
  // payment-proof integration tests; they are not a production persistence path.
  const financeTable = sql.match(/\b(?:FROM|INTO|UPDATE)\s+(finance_payment_statements|finance_statement_import_batches)\b/i)?.[1];
  if (financeTable) {
    const table = financeTable.toLowerCase() === "finance_payment_statements" ? paymentStatements : statementImportBatches;
    const where = sql.split(/\bWHERE\b/i)[1] ?? "";
    const matches = row => {
      for (const field of ["id", "state_id", "site_id", "batch_id", "payment_method_id", "file_hash"]) {
        const match = where.match(new RegExp(`\\b${field}\\s*=\\s*\\$(\\d+)\\b`, "i"));
        if (match && String(row[field] ?? "") !== String(values[Number(match[1]) - 1] ?? "")) return false;
      }
      const sites = where.match(/\bsite_id\s*=\s*ANY\(\$(\d+)::text\[\]\)/i);
      return !sites || values[Number(sites[1]) - 1].includes(row.site_id);
    };
    if (/^\s*SELECT\b/i.test(sql)) {
      const scoped = table.filter(matches);
      if (/\bCOUNT\(\*\)/i.test(sql)) return result([{ total: scoped.length, matched: scoped.filter(row => ["matched", "verified"].includes(row.match_status)).length }]);
      return result(structuredClone(scoped));
    }
    if (/^\s*INSERT\b/i.test(sql)) {
      const columns = sql.match(/\(\s*([\s\S]*?)\)\s*VALUES/i)?.[1].split(",").map(column => column.trim());
      if (!columns || columns.length !== values.length) throw new Error("Unsupported statement test insert shape");
      const row = Object.fromEntries(columns.map((column, index) => [column, ["raw_data", "candidate_orders", "totals"].includes(column) ? JSON.parse(values[index]) : values[index]]));
      row.created_at ??= new Date().toISOString(); row.imported_at ??= row.created_at;
      table.push(row); return result([], 1);
    }
    if (/^\s*UPDATE\b/i.test(sql)) {
      const assignments = sql.match(/\bSET\s+([\s\S]*?)\s+WHERE/i)?.[1] ?? "";
      for (const row of table.filter(matches)) for (const match of assignments.matchAll(/\b([a-z_]+)\s*=\s*(\$(\d+)|'([^']*)'|NULL|now\(\))/gi)) {
        row[match[1]] = match[3] ? values[Number(match[3]) - 1] : match[4] !== undefined ? match[4] : /^NULL$/i.test(match[2]) ? null : new Date().toISOString();
      }
      return result([], table.filter(matches).length);
    }
  }

  if (/^\s*SELECT\s+1\s+FROM\s+app_state\b/i.test(sql)) {
    return result([{ "?column?": 1 }]);
  }
  if (
    /^\s*SELECT\b/i.test(sql) &&
    /\bFROM\s+finance_platform_settlements\b/i.test(sql) &&
    /\bGROUP\s+BY\s+external_order_no\b/i.test(sql)
  ) {
    return result(aggregatedSettlementRows(sql, values));
  }
  if (/^\s*SELECT\b/i.test(sql) && /\bFROM\s+finance_platform_settlements\b/i.test(sql)) {
    const scoped = settlements.filter((row) => {
      if (/\bstate_id\s*=\s*\$1\b/i.test(sql) && String(row.state_id ?? "default") !== String(values[0] ?? "")) return false;
      if (/\bsite_id\s*=\s*ANY\(\$2::text\[\]\)/i.test(sql) && !values[1]?.includes(row.site_id)) return false;
      if (/\bsite_id\s*=\s*\$2\b/i.test(sql) && row.site_id !== values[1]) return false;
      if (/\bplatform\s*=\s*'douyin'/i.test(sql) && row.platform !== "douyin") return false;
      return true;
    });
    return result(scoped);
  }
  if (/\bmobile_history_records AS/.test(sql)) {
    const [, stockItemId, siteId, subTankId, limit, tankGroupId = "", kind = "", reasonStatus = "", offset = 0] = values;
    const groupForSub = id => (state.tankGroups ?? []).find(group => (group.subTanks ?? []).some(tank => tank.id === id))?.id;
    const legacyIds = new Set((state.tankGroups ?? []).map(group => group.legacyRoomId).filter(Boolean));
    const inherited = entry => Array.isArray(entry.inheritedTankGroupIds) ? entry.inheritedTankGroupIds : [];
    const entrySite = entry => entry.siteId || (state.tankGroups ?? []).find(group => group.id === entry.tankGroupId || group.legacyRoomId === entry.tankGroupId && inherited(entry).includes(group.id))?.siteId || "nanjing";
    const tank = stockItemId ? [] : (state.logs ?? []).filter(entry => (!legacyIds.has(entry.tankGroupId) || Array.isArray(entry.inheritedTankGroupIds)) && entrySite(entry) === siteId &&
      (!tankGroupId || (entry.tankGroupId || groupForSub(entry.subTankId)) === tankGroupId || inherited(entry).includes(tankGroupId))).map(entry => ({ kind: "tank", entry }));
    const fish = (state.bioRecords ?? []).filter(entry => {
      if ((subTankId || tankGroupId) && entry.bucketNo) return false;
      const item = (state.stock ?? []).find(stock => stock.id === entry.stockItemId);
      return (stockItemId ? entry.stockItemId === stockItemId : ["manual", ""].includes(entry.sourceType ?? "manual") && (entry.siteId || item?.siteId || "nanjing") === siteId) && (!subTankId || (entry.subTankId || item?.subTankId) === subTankId) &&
        (!tankGroupId || (entry.tankGroupId || groupForSub(entry.subTankId || item?.subTankId)) === tankGroupId);
    }).map(entry => ({ kind: "fish", entry }));
    const water = stockItemId ? [] : (state.waterQualityRecords ?? []).filter(entry => (!legacyIds.has(entry.tankGroupId) || Array.isArray(entry.inheritedTankGroupIds)) &&
      entrySite(entry) === siteId && (!tankGroupId || entry.tankGroupId === tankGroupId || inherited(entry).includes(tankGroupId))).map(entry => ({ kind: "water", entry }));
    const loss = kind === "loss" ? (state.lossRecords ?? []).filter(entry => (entry.siteId || (state.tankGroups ?? []).find(group=>group.id===entry.tankGroupId)?.siteId || "nanjing") === siteId &&
      (!subTankId || entry.subTankId === subTankId) && (!tankGroupId || entry.tankGroupId === tankGroupId) && (!reasonStatus || !String(entry.reason ?? "").trim())).map(entry=>({kind:"loss",entry})) : [];
    const status = stockItemId ? (state.stockStatusHistory ?? []).filter(entry => entry.stockItemId === stockItemId && !entry.eventType).map(entry => ({kind:"status",entry})) : [];
    const records = kind === "loss" ? loss : [...tank, ...fish, ...water, ...status];
    const entryDate = row => row.kind === "water" ? row.entry.measuredAt : row.kind === "status" ? row.entry.changedAt : row.kind === "loss" ? row.entry.createdAt || row.entry.date : row.entry.date;
    const timestamp = row => { const value = entryDate(row); const raw = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value; const parsed=Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(raw) ? raw : `${raw}+08:00`); return Number.isFinite(parsed)?parsed:Number.NEGATIVE_INFINITY; };
    records.sort((a,b)=>timestamp(b)-timestamp(a)||a.kind.localeCompare(b.kind)||String(b.entry.id).localeCompare(String(a.entry.id)));
    return result([{history_total:records.length,history_rows:records.slice(offset,offset+limit)}]);
  }
  if (/\bpicker_records\s+AS\s+MATERIALIZED\b/i.test(sql)) return result(catalogPickerPreviewRows(values));
  if (/^\s*(?:SELECT|WITH)\b/i.test(sql) && /\bFROM\s+app_state\b/i.test(sql)) {
    return result([appStateRow(sql, values)]);
  }
  if (/^\s*SELECT\s+current_database\(\)/i.test(sql)) {
    return result([{ database: "fishroom_route_test", user: "fishroom_route_test" }]);
  }
  if (/^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql)) {
    if (persistWrites && /\b(?:UPDATE|INTO)\s+app_state\b/i.test(sql)) {
      if (/\bSET\s+data\s*=\s*\$2::jsonb/i.test(sql) || /\bVALUES\s*\(\$1,\s*\$2::jsonb/i.test(sql)) {
        state = JSON.parse(values[1]);
        if (/RETURNING revision::text AS version/i.test(sql)) return result([{ version: String(Number(revision) + 1) }], 1);
      } else if (sql.includes("SET data = data || $2::jsonb,") && sql.includes("RETURNING revision::text AS version")) {
        state = { ...state, ...JSON.parse(values[1]) };
        return result([{ version: String(Number(revision) + 1) }], 1);
      } else if (sql.includes("SET data = data || jsonb_set(") && sql.includes("'{bioRecords}'") && !sql.includes("'{}'::jsonb")) {
        state = { ...state, ...JSON.parse(values[1]), bioRecords: [...(state.bioRecords ?? []), ...JSON.parse(values[2])] };
        if (values.length === 4) state.stockStatusHistory = [...(state.stockStatusHistory ?? []), ...JSON.parse(values[3])];
      } else if (/\bSET\s+data\s*=\s*data\s*\|\|/i.test(sql) && /'operationLogs', jsonb_build_array\(\$[25]::jsonb\)/.test(sql)
        && /'waterQualityRecords', CASE|'bioRecords', |'stock', jsonb_set\(parts\.stock/.test(sql)) {
        state = structuredClone(state);
        const water = sql.includes("'waterQualityRecords', CASE");
        const auditIndex = water ? 4 : 1;
        state.operationLogs = [JSON.parse(values[auditIndex]), ...(state.operationLogs ?? []).slice(0, values[auditIndex + 1])];
        if (water) {
          const [, index, stored, mode] = values;
          const records = state.waterQualityRecords ??= [];
          if (mode === "delete") records.splice(index, 1);
          else if (mode === "create") records.push(JSON.parse(stored));
          else records[index] = JSON.parse(stored);
        } else {
          for (const match of sql.matchAll(/jsonb_set\(parts\."?(stock|bioRecords)"?, ARRAY\[\$(\d+)::int::text\], \$(\d+)::jsonb/g)) {
            state[match[1]][values[match[2] - 1]] = JSON.parse(values[match[3] - 1]);
          }
          const append = sql.match(/"bioRecords", '\[\]'::jsonb\) \|\| jsonb_build_array\(\$(\d+)::jsonb\)/);
          if (append) (state.bioRecords ??= []).push(JSON.parse(values[append[1] - 1]));
          const remove = sql.match(/parts\."bioRecords" - \$(\d+)::int/);
          if (remove) state.bioRecords.splice(values[remove[1] - 1], 1);
          const history = sql.match(/"stockStatusHistory", '\[\]'::jsonb\) \|\| \$(\d+)::jsonb/);
          if (history) (state.stockStatusHistory ??= []).push(...JSON.parse(values[history[1] - 1]));
          const notifications = sql.match(/'notifications', \$(\d+)::jsonb/);
          if (notifications) state.notifications = JSON.parse(values[notifications[1] - 1]);
        }
      } else if (/\bUPDATE\s+app_state\s+SET\s+data\s*=\s*(?:data\s*\|\|\s*)?jsonb_set/i.test(sql)) {
        state = structuredClone(state);
        const indexedLossWrite = sql.match(/ARRAY\['(stock|lossRecords|bioRecords)',\$2::text\],\$3::jsonb,false/);
        if (indexedLossWrite) { state[indexedLossWrite[1]][Number(values[1])] = JSON.parse(values[2]); return result([],1); }
        const lossAppend = sql.match(/'\{(bioRecords|lossRecords)\}',COALESCE\(data -> '\1','\[\]'::jsonb\) \|\| \$2::jsonb,true/);
        if (lossAppend) { state[lossAppend[1]]=[...(state[lossAppend[1]]??[]),...JSON.parse(values[1])]; return result([],1); }
        if (/WHEN 'create' THEN COALESCE\(data -> 'waterQualityRecords'/.test(sql)) {
          const [, id, stored, mode] = values; const record = JSON.parse(stored);
          state.waterQualityRecords = mode === "create" ? [...(state.waterQualityRecords ?? []), record] : mode === "update"
            ? (state.waterQualityRecords ?? []).map(item => item.id === id ? record : item) : (state.waterQualityRecords ?? []).filter(item => item.id !== id);
          return result([], 1);
        }
        if (/WHEN 'create' THEN COALESCE\(data -> 'logs'/.test(sql)) {
          const [, id, storedLog, mode] = values;
          const log = JSON.parse(storedLog);
          state.logs = mode === "create" ? [...(state.logs ?? []), log] : mode === "update" ? (state.logs ?? []).map(item => item.id === id ? log : item) : (state.logs ?? []).filter(item => item.id !== id);
          return result([], 1);
        }
        if (/CASE WHEN \$3::boolean THEN/.test(sql) && /bio_row.item ->> 'sourceLogId'/.test(sql)) {
          const [, id, removeExisting, bioUpdates] = values;
          state.bioRecords = [...(state.bioRecords ?? []).filter(record => !removeExisting || !(record.sourceType === "dailyLog" && record.sourceLogId === id)), ...JSON.parse(bioUpdates)];
          return result([], 1);
        }
        if (/SELECT \$2::jsonb AS entry/.test(sql) && /operation_row.ordinality <= \$3/.test(sql)) {
          state.operationLogs = [JSON.parse(values[1]), ...(state.operationLogs ?? []).slice(0, values[2])];
          return result([], 1);
        }
        for (const match of sql.matchAll(/'\{([A-Za-z][A-Za-z0-9]*)\}',\s*\$(\d+)::jsonb,\s*true/gi)) state[match[1]] = JSON.parse(values[Number(match[2]) - 1]);
        const stockReplace = sql.match(/stock_row\.stock_item\s*->>\s*'id'[\s\S]*?=\s*\$(\d+)\s+THEN\s*\$(\d+)::jsonb/);
        if (stockReplace) state.stock = (state.stock ?? []).map((item) => item.id === values[Number(stockReplace[1]) - 1] ? JSON.parse(values[Number(stockReplace[2]) - 1]) : item);
        const appendRecord = sql.match(/data\s*->\s*'bioRecords'[\s\S]*?\|\|\s*jsonb_build_array\(\$(\d+)::jsonb\)/);
        if (appendRecord) state.bioRecords = [...(state.bioRecords ?? []), JSON.parse(values[Number(appendRecord[1]) - 1])];
        const appendStatusHistory = sql.match(/COALESCE\(data\s*->\s*'stockStatusHistory',\s*'\[\]'::jsonb\)\s*\|\|\s*\$(\d+)::jsonb/);
        if (appendStatusHistory) state.stockStatusHistory = [...(state.stockStatusHistory ?? []), ...JSON.parse(values[Number(appendStatusHistory[1]) - 1])];
      }
    }
    return result([], 1);
  }
  return result();
}

class TestClient {
  async query(query, values) {
    if (!persistWrites) return runQuery(query, values);
    const sql = String(query?.text ?? query ?? "").trim();
    if (/^BEGIN\b/i.test(sql)) { this.inTransaction = true; return result(); }
    if (/^COMMIT\b/i.test(sql)) {
      if (this.workingState) { state = this.workingState; revision = String(Number(revision) + 1); }
      if (this.workingOwners) serviceOwners = this.workingOwners;
      if (this.workingStatements) paymentStatements = this.workingStatements;
      if (this.workingStatementBatches) statementImportBatches = this.workingStatementBatches;
      this.finish(); return result();
    }
    if (/^ROLLBACK\b/i.test(sql)) { this.finish(); return result(); }
    if (this.inTransaction && /\bFOR UPDATE\b/i.test(sql) && !this.releaseLock) {
      const previous = writeLock;
      writeLock = new Promise((resolve) => { this.releaseLock = resolve; });
      await previous;
      this.workingState = structuredClone(state);
      this.workingOwners = new Map(serviceOwners);
      this.workingStatements = structuredClone(paymentStatements);
      this.workingStatementBatches = structuredClone(statementImportBatches);
    }
    if (/^INSERT INTO customer_service_initializations\b/i.test(sql)) return result([{ state_id: values[0] }]);
    if (/^INSERT INTO customer_service_owners\b/i.test(sql)) {
      let count = 0;
      for (const row of JSON.parse(values[2])) {
        if (this.workingOwners.has(row.customerId)) continue;
        this.workingOwners.set(row.customerId, { customer_id: row.customerId, owner_id: row.ownerId,
          owner_name: row.ownerName, source: values[1] });
        count++;
      }
      return result([], count);
    }
    if (/^SELECT\b.*\bFROM customer_service_owners\b/is.test(sql)) {
      const rows = [...(this.workingOwners ?? serviceOwners).values()];
      return result(rows.filter(row => values[1] === undefined || row.customer_id === values[1]));
    }
    if (!this.workingState) return runQuery(query, values);
    const persisted = state;
    const persistedStatements = paymentStatements, persistedBatches = statementImportBatches;
    state = this.workingState;
    paymentStatements = this.workingStatements;
    statementImportBatches = this.workingStatementBatches;
    try {
      const previousStatusHistoryCount = (state.stockStatusHistory ?? []).length;
      const response = runQuery(query, values);
      if (failStatusHistoryWrite && /^UPDATE\b/i.test(sql) && (sql.includes("'{stockStatusHistory}'") ||
          (state.stockStatusHistory ?? []).length > previousStatusHistoryCount)) {
        failStatusHistoryWrite = false;
        throw Object.assign(new Error("Injected status journal database failure"), { code: "XX000" });
      }
      if (failNewCustomerEvidenceWrite && /^UPDATE\b/i.test(sql) && sql.includes("'{newCustomerEvidenceAttachments}'")) {
        failNewCustomerEvidenceWrite = false;
        throw Object.assign(new Error("Injected evidence database failure"), { code: "XX000" });
      }
      return response;
    }
    finally {
      this.workingState = state; this.workingStatements = paymentStatements; this.workingStatementBatches = statementImportBatches;
      state = persisted; paymentStatements = persistedStatements; statementImportBatches = persistedBatches;
    }
  }

  finish() { this.inTransaction = false; this.workingState = null; this.workingOwners = null; this.workingStatements = null; this.workingStatementBatches = null; this.releaseLock?.(); this.releaseLock = null; }
  release() { this.finish(); }
}

export class Pool extends EventEmitter {
  query(query, values) {
    return Promise.resolve(runQuery(query, values));
  }

  connect() {
    return Promise.resolve(new TestClient());
  }

  end() {
    return Promise.resolve();
  }
}

export default { Pool };
