import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { usageWindow } from "../board.mjs";
import { dayRange, missingWindows, UsageHistory } from "../usage-history.mjs";

const config = { magpieDir: "/isolated/magpie", timezone: "Asia/Shanghai" };
const person = { id: "cn:fixture", realm: "cn", key: "fake-personal-key", auth: { domain: "fake-domain", access: "fake-access" } };
const date = "2026-12-03";
const snap = { date, credit: 13.25, count: 2, charges: 1, models: [{ model: "Fixture Model", credit: 13.25, count: 2 }] };
const directory = t => {
  const dir = mkdtempSync(join(tmpdir(), "wb-usage-history-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
};

test("daily usage replaces overlapping observations and never persists account or request secrets", t => {
  const dir = directory(t), archive = new UsageHistory(dir), intl = { ...person, id: "intl:fixture", realm: "intl" };
  archive.observe(config, person, { days: [{ ...snap, input: "private-request-body", rid: "private-request-id" }],
    grants: [{ at: Date.parse(date + "T03:00:00Z"), credit: 4.5 }], stamp: date + "T10:00:00Z" });
  archive.observe(config, person, { days: [{ ...snap, credit: 14 }] });
  archive.observe(config, person, { days: [{ ...snap, credit: 200 }], source: "backfill" });
  archive.observe(config, intl, { days: [{ ...snap, credit: 7 }] });
  archive.flush();
  const file = join(dir, "usage-history.json"), raw = readFileSync(file, "utf8");
  assert.doesNotMatch(raw, /fake-personal-key|fake-domain|fake-access|private-request|\/isolated\/magpie|cn:fixture|intl:fixture/);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  const restored = new UsageHistory(dir);
  assert.deepEqual(restored.read(config, person)[date], { credit: 14, count: 2, charges: 1, models: snap.models, gained: 4.5, creditUnitsGained: 4.5, source: "live" });
  assert.equal(restored.read(config, intl)[date].credit, 7);
  assert.deepEqual(restored.read({ ...config, magpieDir: "/isolated/other" }, person), {});
  assert.deepEqual(Object.keys(restored.public(config, [intl])), [intl.id]);
  assert.equal(restored.read(config, person)["2026-12-02"].gained, 0);
});

test("same enterprise has one team key, separate from personal history or a different enterprise", t => {
  const archive = new UsageHistory(directory(t));
  const enterprise = (id, enterpriseId) => ({ ...person, id, enterprise: true, auth: { ...person.auth, enterpriseId } });
  const a = enterprise("team-user-a", "fictional-team"), b = enterprise("team-user-b", "fictional-team"), c = enterprise("team-user-c", "different-team");
  archive.observe(config, a, { days: [snap], grants: [{ at: Date.parse(date), credit: 90 }], stamp: date, source: "backfill" });
  const views = archive.public(config, [a, b, c, person]);
  assert.equal(views[a.id].team, views[b.id].team);
  assert.notEqual(views[a.id].team, views[c.id].team);
  assert.equal(views[a.id].days[date].gained, undefined);
  assert.equal(views[person.id].team, undefined);
  assert.deepEqual(views[person.id].days, {});
});

test("unreadable or incompatible archive is preserved, and an isolated in-memory fallback still works", t => {
  const dir = directory(t), file = join(dir, "usage-history.json");
  for (const before of ["null", "{broken", '{"version":9,"accounts":{}}']) {
    writeFileSync(file, before);
    const archive = new UsageHistory(dir);
    assert.equal(archive.readOnly, true);
    archive.observe(config, person, { days: [snap] });
    archive.flush();
    assert.equal(archive.read(config, person)[date].credit, snap.credit);
    assert.equal(readFileSync(file, "utf8"), before);
  }
});

test("bounded backfill groups missing credit dates and rejects reversed, impossible and excessive ranges", () => {
  assert.throws(() => dayRange("2026-02-30", "2026-03-05"), /有效/);
  assert.throws(() => dayRange("2026-12-04", "2026-12-01"), /有效/);
  assert.throws(() => dayRange("2024-01-01", "2026-12-01"), /有效/);
  const days = dayRange("2026-11-01", "2026-12-04");
  const windows = missingWindows({ "2026-11-02": { credit: 0 }, "2026-12-04": { gained: 0 } }, days);
  assert.deepEqual(windows.map(d => d.length), [1, 30, 2]);
  assert.deepEqual(windows.flat(), days.filter(d => d !== "2026-11-02"));
});

test("read-only backfill archives only observed days with per-model totals and charged-request counts", async () => {
  const start = "2026-12-01", observed = "2026-12-02", calls = [];
  const fixture = { requestId: "request-1", requestTime: observed + " 09:00:00", model: "A", credit: 3.5, input: "never expose" };
  const client = { request: async (path, { body }) => {
    calls.push([path, body]);
    return { data: [fixture, fixture, { ...fixture, requestId: "request-2", credit: 0, model: "B" }] };
  } };
  const out = await usageWindow(client, dayRange(start, date), { historical: true });
  assert.deepEqual(calls, [["/billing/meter/get-user-request-usage",
    { startTime: start + " 00:00:00", endTime: date + " 23:59:59", pageNum: 1, pageSize: 3000 }]]);
  assert.deepEqual(out.archiveDays, [{ date: observed, credit: 3.5, count: 2, charges: 1,
    models: [{ model: "A", credit: 3.5, count: 1 }, { model: "B", credit: 0, count: 1 }] }]);
  assert.doesNotMatch(JSON.stringify(out.archiveDays), /request-1|never expose/);
  const empty = await usageWindow({ request: async () => ({ data: [] }) }, [observed], { historical: true });
  assert.deepEqual(empty.archiveDays, []);
});

test("truncated request pagination is not archived as complete", async () => {
  const sameSecond = Array.from({ length: 3000 }, (_, i) => ({ requestId: String(i), requestTime: date + " 00:00:00", credit: 1, model: "A" }));
  const out = await usageWindow({ request: async () => ({ data: sameSecond }) }, [date], { historical: true });
  assert.equal(out.incomplete, true);
  assert.deepEqual(out.archiveDays, []);
});

test("runner handles explicit backfill for known accounts only, preserves gaps, and never queues execution", async t => {
  const { Runner } = await import("../runner.mjs");
  const { billingTimezone } = await import("../usage-history.mjs");
  const shift = offset => new Intl.DateTimeFormat("en-CA", { timeZone: billingTimezone }).format(Date.now() - offset * 86400_000);
  const [first, last] = [shift(10), shift(8)], calls = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const r = new Runner(directory(t), { fetcher: async (url, options) => {
    calls.push(new URL(url).pathname);
    const body = JSON.parse(options.body);
    assert.equal(body.startTime, first + " 00:00:00");
    assert.equal(body.endTime, last + " 23:59:59");
    await held;
    return Response.json({ code: 0, data: { data: [{ requestId: "fixture", requestTime: first + " 20:00:00", model: "Test Model", credit: 9, inputTrunc: "not-published" }] } });
  } });
  r.config = () => ({ ...config, timezone: "America/Los_Angeles" });
  r.list = () => [person];
  r.publish = () => {};
  assert.throws(() => r.requestUsageHistory({ from: first, to: shift(0), accounts: [person.id] }), /已结束/);
  assert.throws(() => r.requestUsageHistory({ from: first, to: last, accounts: ["missing"] }), /账号列表/);
  assert.equal(calls.length, 0);
  const receipt = r.pageRequest({ action: "usage-history", id: "history-fixture", at: Date.now(), from: first, to: last, accounts: [person.id] });
  assert.equal(receipt.ok, true);
  assert.equal(r.working(), true);
  assert.throws(() => r.requestUsageHistory({ from: first, to: last, accounts: [person.id] }), /正在补读/);
  const pending = r.usageBackfill; release(); await pending;
  assert.deepEqual(calls, ["/billing/meter/get-user-request-usage"]);
  const published = r.usageHistory.public(r.config(), [person]);
  assert.equal(published[person.id].days[first].credit, 9);
  assert.equal(published[person.id].days[last], undefined);
  assert.doesNotMatch(JSON.stringify(published), /not-published|fake-access/);
  assert.equal(r.working(), false);
  assert.equal(r.state.jobs.length, 0);
  assert.throws(() => r.requestUsageHistory({ from: first, to: last, accounts: [person.id] }), /刚检查过/);
});

test("an ambiguous billed row does not turn an unknown day into zero", async () => {
  const client = { request: async () => ({ data: [{ requestId: "fixture", requestTime: date + " 00:01:00", model: "A", credit: null }] }) };
  const { archiveDays, partialDays } = await usageWindow(client, [date], { usageIds: true });
  assert.deepEqual(archiveDays, []);
  assert.deepEqual(partialDays, [date]);
});

test("shared renderer combines observed totals without inventing missing days or double-counting archive and live", async () => {
  const { runInNewContext } = await import("node:vm");
  const sandbox = { document: { addEventListener() {} } };
  runInNewContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), sandbox);
  const { WBUsage } = sandbox;
  const one = { id: "account-1", usage: { days: [{ date, credit: 100, count: 5 }, { date: "2026-12-02", credit: 88 }], partialDays: ["2026-12-02"] } };
  const team = { id: "account-2", enterprise: true }, other = { ...team, id: "account-3" };
  const view = { usageHistory: { [one.id]: { days: { [date]: { credit: 7.5, gained: 2.5, count: 3, charges: 1 } } },
    [team.id]: { team: "fixture-team" }, [other.id]: { team: "fixture-team" } } };
  const totals = WBUsage.stats(view, one, ["2026-12-01", "2026-12-02", date]);
  assert.equal(totals.credit, 7.5);
  assert.equal(totals.gained, 2.5);
  assert.equal(totals.charges, 1);
  assert.equal(totals.seen, 1);
  assert.equal(WBUsage.stats(view, one, ["2026-12-02"]).credit, null);
  assert.equal(WBUsage.teams(view, [one, team, other]).length, 1);
});

test("Usage defaults to all realms including deduplicated enterprise spending, keeps subtotals, and supports switching to Enterprise or International", async () => {
  const { runInNewContext } = await import("node:vm");
  const unfold = node => [node, ...(node?.children || []).flatMap(unfold)];
  const classed = (root, cls) => unfold(root).filter(n => n?.className?.split(" ").includes(cls));
  const sandbox = { document: { addEventListener() {}, createElement(tag) {
    return { tag, children: [], dataset: {}, addEventListener() {}, style: { setProperty() {} }, attrs: {}, textContent: "",
      append(...nodes) { this.children.push(...nodes); }, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; } };
  } } };
  runInNewContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), sandbox);
  const { WBUsage } = sandbox;
  const cn = { id: "cn:a", realm: "cn", name: "示例 A" }, intl = { id: "intl:a", realm: "intl", name: "示例 B" };
  const team = { id: "cn:team", realm: "cn", name: "示例团队", enterprise: true };
  const peer = { id: "cn:team2", realm: "cn", name: "示例同事", enterprise: true };
  const snapshot = (credit, gained, model = "Fixture") => ({ days: { [date]: { credit, gained, charges: 1, models: [{ model, credit, count: 1 }] } } });
  const view = { usageHistory: {
    [cn.id]: snapshot(18.5, 40),
    [intl.id]: snapshot(3, 5),
    [team.id]: { ...snapshot(500, 200, "EntModel"), team: "same-team" },
    [peer.id]: { ...snapshot(500, 200, "EntPeer"), team: "same-team" }
  } };
  const paint = (rows, data = view) => WBUsage.render(rows, data, Date.parse(date + "T01:00:00Z"));
  const root = paint([cn, intl, team, peer]), [spend, gain] = classed(root, "ua-kpi");
  const text = n => unfold(n).map(x => typeof x === "string" ? x : x?.textContent || "").join(" ").replace(/\s+/g, " ").replace(/(\d) (\.\d)/g, "$1$2");
  assert.match(text(spend), /今日消耗合计.*521\.5.*国内 18\.5.*国际 3.*企业 500/);
  assert.match(text(gain), /今日获得.*\+45/);
  const legacy = snapshot(18.5, 15500);
  legacy.days[date].legacyGained = legacy.days[date].gained;
  delete legacy.days[date].gained;
  const qualified = paint([cn, intl], { usageHistory: { [cn.id]: legacy, [intl.id]: snapshot(3, 5) } });
  const qualifiedGain = text(classed(qualified, "ua-kpi")[1]);
  assert.match(qualifiedGain, /已核实入账.*\+5.*1 条入账待核实/);
  assert.doesNotMatch(qualifiedGain, /15,?500/);

  assert.doesNotMatch(text(spend), /1,021\.5/);
  assert.match(text(root), /示例团队.*企业.*500 积分/);
  assert.match(text(root), /EntModel.*500 积分/);

  const incomplete = paint([cn, intl, team], { usageHistory: { [cn.id]: snapshot(18.5, 40), [team.id]: { ...snapshot(500, 0), team: "same-team" } } });
  assert.match(text(classed(incomplete, "ua-kpi")[0]), /国内 18\.5.*国际 —.*企业 500/);
  assert.match(text(classed(incomplete, "ua-banner")[0]), /部分日期缺少账单/);
  assert.doesNotMatch(text(incomplete), /仅汇总已有记录|未留存历史入账|按已记录请求汇总|不保存扣分明细/);

  WBUsage.enter("enterprise");
  const onlyEnt = paint([cn, intl, team, peer]);
  const [entSpend, entGain, entNet] = classed(onlyEnt, "ua-kpi");
  assert.match(text(entSpend), /今日消耗.*500/);
  assert.match(text(entGain), /无每日入账/);
  assert.doesNotMatch(text(entGain), /—\s*积分/);
  assert.doesNotMatch(text(entNet), /—\s*积分/);
  assert.match(text(onlyEnt), /每天的消耗/);
  assert.match(text(onlyEnt), /消耗柱图/);
  assert.match(text(onlyEnt), /EntModel.*500 积分/);

  WBUsage.enter("intl");
  const onlyIntl = paint([cn, intl, team]);
  assert.doesNotMatch(text(classed(onlyIntl, "ua-kpi")[0]), /合计|18\.5|500/);
  assert.match(text(classed(onlyIntl, "ua-kpi")[0]), /今日消耗.*3/);
});

test("enterprise usageWindow archives team daily credit alongside login charges and per-model totals without secrets", async () => {
  const client = {
    request: async path => {
      if (path === "/billing/meter/get-user-daily-usage") return { data: [{ date, credit: 120.5 }] };
      return { data: [{ requestId: "ent-req-1", requestTime: date + " 10:00:00", model: "EntModel", credit: 12.5, input: "secret-prompt" }] };
    }
  };
  const out = await usageWindow(client, [date], { enterprise: true, usageIds: true });
  assert.deepEqual(out.archiveDays, [{
    date, credit: 120.5, count: 1, charges: 1,
    models: [{ model: "EntModel", credit: 12.5, count: 1 }]
  }]);
  assert.doesNotMatch(JSON.stringify(out.archiveDays), /ent-req-1|secret-prompt/);
});

test("Usage pure-SVG chart supports diverging bars, curve mode with honest gap breaks, consistent model tones, and custom range", async () => {
  const { runInNewContext } = await import("node:vm");
  const unfold = node => [node, ...(node?.children || []).flatMap(unfold)];
  const classed = (root, cls) => unfold(root).filter(n => n?.className?.split(" ").includes(cls));
  const text = n => unfold(n).map(x => typeof x === "string" ? x : x?.textContent || "").join(" ").replace(/\s+/g, " ").replace(/(\d) (\.\d)/g, "$1$2");
  let current = null;
  const makeEl = tag => ({
    tag, children: [], dataset: {}, addEventListener() {}, style: { setProperty() {} }, attrs: {}, textContent: "", isConnected: true,
    classList: { add() {}, remove() {}, toggle() {} },
    append(...nodes) { this.children.push(...nodes); }, prepend(...nodes) { this.children.unshift(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; }, remove() {},
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    replaceWith(next) { current = next; }
  });
  const sandbox = { document: { addEventListener() {}, createElement: makeEl, querySelectorAll: () => [] } };
  runInNewContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), sandbox);
  const { WBUsage } = sandbox;
  const a = { id: "cn:a", realm: "cn", name: "主力号", balance: { balance: 1200 } };
  const models = ["M1", "M2", "M3", "M4"].map((model, i) => ({ model, credit: 40 - i * 8, count: 4 - i }));
  const view = { usageHistory: { [a.id]: { days: {
    "2026-11-29": { credit: 30, count: 3, charges: 3, models },
    "2026-12-01": { credit: 50, count: 5, charges: 5, models },
    [date]: { credit: 100, gained: 140, count: 10, charges: 8, models }
  } } } };
  current = WBUsage.render([a], view, Date.parse(date + "T01:00:00Z"));

  // Today's SVG column is active with both gain & spend bars; 2026-12-01 has spend without recorded gain
  // so no gain bar is fabricated; 2026-11-30 is missing so neither bar is drawn.
  const groups = classed(current, "ua-svg-col-group");
  const todayGrp = groups.find(g => g.getAttribute("data-bucket") === date);
  const pastGrp = groups.find(g => g.getAttribute("data-bucket") === "2026-12-01");
  const gapGrp = groups.find(g => g.getAttribute("data-bucket") === "2026-11-30");
  const todayHit = classed(todayGrp, "ua-svg-hit")[0];
  assert.equal(todayHit.getAttribute("aria-pressed"), "true");
  assert.equal(classed(todayGrp, "ua-svg-bar-gain").length, 1);
  assert.equal(classed(todayGrp, "ua-svg-bar-spend").length, 1);
  assert.equal(classed(pastGrp, "ua-svg-bar-gain").length, 0);
  assert.equal(classed(pastGrp, "ua-svg-bar-spend").length, 1);
  assert.equal(classed(gapGrp, "ua-svg-bar-spend").length, 0);

  // Switching to smooth curve mode renders SVG paths cleanly and does not bridge across missing dates.
  const curveBtn = unfold(current).find(n => n?.dataset?.usageControl === "chart-mode:curve");
  curveBtn.onclick();
  assert.equal(classed(current, "ua-chart-svg")[0].getAttribute("data-chart-mode"), "curve");
  // Spend exists on 11-29, 12-01, 12-03 with missing days in between => 3 single-point nodes, 0 bridged segments.
  const spendSeries = unfold(current).find(n => n?.getAttribute?.("data-series") === "is-spend");
  assert.equal(classed(spendSeries, "ua-svg-curve").length, 0);
  assert.equal(classed(spendSeries, "ua-svg-node").length, 3);

  // Switch back to bars mode cleanly.
  const barsBtn = unfold(current).find(n => n?.dataset?.usageControl === "chart-mode:bars");
  barsBtn.onclick();
  assert.equal(classed(current, "ua-chart-svg")[0].getAttribute("data-chart-mode"), "bars");

  // All 4 model ranking bars keep the consistent neutral slate tone (no wrap-around back to accent at #4).
  const modelFills = classed(current, "ua-rank-track").slice(1).map(t => t.children[0]?.className);
  assert.deepEqual(modelFills, ["is-model", "is-model", "is-model", "is-model"]);

  // Custom date range updates both desktop custom trigger and single narrow period menu without duplicating "自选".
  const inputs = unfold(current).filter(n => n?.tag === "input" && n.type === "date");
  inputs[0].value = "2026-12-01"; inputs[1].value = date;
  const apply = unfold(current).find(n => n?.dataset?.usageControl === "period:apply");
  apply.onclick();
  const customPop = classed(current, "ua-custom")[0];
  assert.equal(customPop.dataset.active, "true");
  assert.match(text(customPop.children[0]), /12\/01–12\/03/);
  assert.equal(classed(current, "ua-period-narrow").length, 1);
  assert.match(text(classed(current, "ua-period-narrow")[0].children[0]), /12\/01–12\/03/);
});

test("Board realm summary strip orders earned today first, spend second, and 7-day trend third", async () => {
  const { runInNewContext } = await import("node:vm");
  const unfold = node => [node, ...(node?.children || []).flatMap(unfold)];
  const classed = (root, cls) => unfold(root).filter(n => n?.className?.split(" ").includes(cls));
  const text = n => unfold(n).map(x => typeof x === "string" ? x : x?.textContent || "").join(" ");
  const makeEl = tag => ({
    tag, children: [], dataset: {}, addEventListener() {}, style: { setProperty() {} }, attrs: {}, textContent: "",
    get lastChild() { return this.children.at(-1); },
    classList: { toggle() {}, add() {}, remove() {} },
    append(...nodes) { this.children.push(...nodes); }, replaceChildren(...nodes) { this.children = [...nodes]; },
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    removeAttribute(k) { delete this.attrs[k]; }, querySelectorAll: () => []
  });
  const doc = { addEventListener() {}, createElement: makeEl, createElementNS: (_, tag) => makeEl(tag), getElementById: () => null, body: { dataset: {} }, activeElement: null };
  const sandbox = { document: doc, localStorage: { getItem: () => null, setItem() {} }, globalThis: null };
  sandbox.globalThis = sandbox;
  runInNewContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), sandbox);
  runInNewContext(readFileSync(new URL("../page/board.js", import.meta.url), "utf8"), sandbox);
  const host = makeEl("section");
  const now = Date.parse(date + "T03:00:00Z");
  const view = {
    accounts: [{
      id: "cn:a", name: "主力号", realm: "cn", enterprise: false, errors: {},
      balance: { balance: 500, size: 1000, packages: [] },
      usage: { days: [{ date, credit: 25, count: 3 }], credit: 25, count: 3, models: [], recent: [] },
      ledger: { earned: { day: date, total: 100, modules: { checkin: 100 } }, entries: [] }
    }],
    usageHistory: { "cn:a": { days: { [date]: { credit: 25, gained: 100, count: 3, charges: 3 } } } }
  };
  sandbox.WBBoard.render(host, view, now);
  const cells = classed(host, "wb-realm-cell");
  assert.equal(cells.length, 3);
  assert.match(text(cells[0]), /今日获得.*\+100.*积分/);
  assert.match(text(cells[1]), /今日消耗.*25.*积分/);
  assert.match(text(cells[2]), /近 7 天趋势/);
});

test("upgrade with historical non-credit contamination keeps old records and qualifies monthly gains", async t => {
  const dir = directory(t), file = join(dir, "usage-history.json");
  const archive = new UsageHistory(dir);
  const day1 = "2026-12-08", day2 = "2026-12-15";
  archive.observe(config, person, { days: [{ ...snap, date: day1 }, { ...snap, date: day2 }] });
  archive.flush();
  const legacy = JSON.parse(readFileSync(file, "utf8")), key = Object.keys(legacy.accounts)[0];
  for (const date of [day1, day2]) legacy.accounts[key][date].gained = 15500;
  writeFileSync(file, JSON.stringify(legacy));
  const upgraded = new UsageHistory(dir);
  const grant = date => ({ at: Date.parse(date + "T03:00:00Z"), credit: 500 });
  upgraded.observe(config, person, { grants: [grant(day1), grant(day2)], stamp: "2026-12-16T10:00:00Z" });
  upgraded.observe(config, person, { days: [{ ...snap, date: day1, credit: 99 }], source: "backfill" });
  upgraded.flush();
  const reloaded = new UsageHistory(dir);
  assert.equal(reloaded.read(config, person)[day1].gained, 15500);
  const view = { usageHistory: reloaded.public(config, [person]) };
  assert.equal(view.usageHistory[person.id].days[day1].legacyGained, 15500);
  assert.equal(view.usageHistory[person.id].days[day1].gained, undefined);
  assert.equal(view.usageHistory[person.id].days[day2].gained, 500);
  const { runInNewContext } = await import("node:vm");
  const sandbox = { document: { addEventListener() {} } };
  runInNewContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), sandbox);
  const month = sandbox.WBUsage.stats(view, person, dayRange("2026-12-01", "2026-12-31"));
  assert.equal(month.gained, 500);
  assert.equal(month.legacyGainDays, 1);
  assert.equal(month.credit, 26.5);
  const downgraded = JSON.parse(readFileSync(file, "utf8"));
  downgraded.accounts[key][day2].gained = 15500;
  writeFileSync(file, JSON.stringify(downgraded));
  assert.equal(new UsageHistory(dir).public(config, [person])[person.id].days[day2].legacyGained, 15500);
});

test("seven Beijing days cross month boundaries, exclude unmarked zero and retain old values through spend backfill", async t => {
  const dir = directory(t), file = join(dir, "usage-history.json");
  const initial = new UsageHistory(dir);
  initial.observe(config, person, { days: [{ ...snap, date: "2026-11-25" }] });
  initial.flush();
  const raw = JSON.parse(readFileSync(file, "utf8")), key = Object.keys(raw.accounts)[0];
  raw.accounts[key]["2026-11-25"].gained = 0; // unknown is not a verified zero
  raw.accounts[key]["2026-11-26"] = { gained: 15500 }; // spend was not observed
  raw.accounts[key]["2026-11-27"] = { gained: 999 };
  writeFileSync(file, JSON.stringify(raw));
  const archive = new UsageHistory(dir);
  const stamp = "2026-12-03T00:30:00+08:00"; // first covered day is Nov 27
  const grant = (at, credit) => ({ at: Date.parse(at), credit });
  archive.observe({ ...config, timezone: "America/Los_Angeles" }, person, {
    stamp, grants: [grant("2026-11-26T23:59:59+08:00", 700),
      grant("2026-11-27T00:00:00+08:00", 50), grant("2026-11-30T23:59:59+08:00", 1.25),
      grant("2026-12-01T00:00:00+08:00", 2.75)]
  });
  archive.observe(config, person, { days: [{ ...snap, date: "2026-11-26", credit: 9 }], source: "backfill" });
  archive.observe(config, person, { days: [{ ...snap, date: "2026-11-27", credit: 5 }], stamp }); // failed balance read
  archive.observe(config, person, { days: [{ ...snap, date: "2026-11-28", credit: 3 }],
    source: "backfill", grants: [grant("2026-11-28T09:00:00+08:00", 999)], stamp });
  archive.flush();
  const reloaded = new UsageHistory(dir), days = reloaded.public(config, [person])[person.id].days;
  assert.equal(days["2026-11-25"].legacyGained, 0);
  assert.equal(days["2026-11-26"].legacyGained, 15500);
  assert.equal(days["2026-11-26"].credit, 9);
  assert.equal(days["2026-11-27"].gained, 50);
  assert.equal(days["2026-11-28"].gained, 0);
  assert.equal(days["2026-12-03"].gained, 0);
  assert.equal(days["2026-12-04"], undefined);
  assert.equal(reloaded.read(config, person)["2026-11-26"].gained, 15500);
  assert.equal(reloaded.read(config, person)["2026-11-27"].credit, 5);
  assert.equal(reloaded.read(config, person)["2026-11-28"].credit, 3);
  const { runInNewContext } = await import("node:vm");
  const sandbox = { document: { addEventListener() {} } };
  runInNewContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), sandbox);
  const view = { usageHistory: reloaded.public(config, [person]) };
  const november = sandbox.WBUsage.stats(view, person, dayRange("2026-11-01", "2026-11-30"));
  const december = sandbox.WBUsage.stats(view, person, dayRange("2026-12-01", "2026-12-03"));
  assert.deepEqual([november.gained, november.legacyGainDays, november.gainedDays, november.credit], [51.25, 2, 4, 30.25]);
  assert.deepEqual([december.gained, december.legacyGainDays, december.gainedDays], [2.75, 0, 3]);
  assert.equal(sandbox.WBUsage.stats(view, person, ["2026-11-25", "2026-11-26"]).gained, null);
  assert.doesNotMatch(JSON.stringify(view), /creditUnitsGained/);
});

test("official check-in receipt attributes an existing grant without creating a second historical gain on either realm", async t => {
  const { Runner } = await import("../runner.mjs");
  const { summarize } = await import("../board.mjs");
  const { mkdirSync } = await import("node:fs");
  const { calendar, defaults } = await import("../storage.mjs");
  const dir = directory(t), magpieDir = join(dir, "magpie");
  mkdirSync(magpieDir);
  const cfg = { ...defaults, ...config, magpieDir };
  const cn = { ...person, key: "workbuddy#fixture", name: "Fixture" };
  const intl = { ...person, id: "intl:fixture", realm: "intl", key: "workbuddy-ai#fixture", name: "Fixture" };
  const now = Date.now(), at = now, day = calendar(new Date(at), "Asia/Shanghai").day;
  const file = join(magpieDir, "plugin-checkin.json");
  const records = {
    ["workbuddy|" + cn.key]: { day, at: new Date(at).toISOString(), outcome: "claimed", credit: 100 },
    ["workbuddy-ai|" + intl.key]: { day, at: new Date(at).toISOString(), outcome: "claimed", credit: 30 },
    ["workbuddy|" + intl.key]: { day, at: new Date(at).toISOString(), outcome: "claimed", credit: 999 }
  };
  writeFileSync(file, JSON.stringify(records));
  const r = new Runner(dir, { fetcher: async () => { throw new Error("unexpected upstream request"); } });
  r.config = () => cfg;
  r.list = () => [cn, intl];
  const pack = (credit, unit, time = at) => ({ PackageName: "Bonus Pack", CreateTime: time,
    CapacitySize: credit, CapacityRemain: credit, CapacityUnit: unit });
  const balances = [summarize([pack(100, "credits"), pack(15000, "point")], now),
    summarize([pack(30, "credit"), pack(50, "credit"), pack(15000, "point")], now)];
  // A separate 50-credit Bonus Pack stays daily activity, not daily check-in.
  r.board.accounts = [cn, intl].map(({ auth, ...a }, i) => ({ ...a, balance: balances[i] }));
  for (const [i, a] of [cn, intl].entries()) r.usageHistory.observe(cfg, a, { grants: balances[i].grants, stamp: now });
  r.usageHistory.flush();
  const view = r.boardView();
  assert.deepEqual(view.accounts.map(a => [a.checkin.source, a.checkin.credit]), [["magpie", 100], ["magpie", 30]]);
  assert.deepEqual(view.accounts.map(a => a.ledger.earned.modules), [{ checkin: 100 }, { checkin: 30, active: 50 }]);
  assert.deepEqual([cn, intl].map(a => view.usageHistory[a.id].days[day].gained), [100, 80]);
  assert.equal(readFileSync(file, "utf8"), JSON.stringify(records));
  assert.doesNotMatch(JSON.stringify(view.usageHistory), /15000|fake-access|creditUnitsGained/);
});

test("the live board reconciles same-login Beijing days from unit evidence, without subtracting a fixed amount", async t => {
  const { Runner } = await import("../runner.mjs");
  const { defaults } = await import("../storage.mjs");
  const { runInNewContext } = await import("node:vm");
  const now = Date.parse("2026-12-17T12:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const dir = directory(t), cfg = { ...defaults, magpieDir: dir, timezone: "America/Los_Angeles" };
  const a = { ...person, enabled: true, key: "workbuddy#test", name: "Sample", auth: { ...person.auth, uid: "test" } };
  const pack = (date, size, unit) => ({ CycleStartTime: date + " 00:00:00", CapacitySizePrecise: size, CapacityRemain: 0, CapacityUnit: unit });
  const rows = [
    pack("2026-12-08", 500, "credits"), pack("2026-12-08", 15000, "POINT"),
    pack("2026-12-05", 500, "credit"), pack("2026-12-04", 100, "point"),
    pack("2026-12-03", 20, "credits"), pack("2026-12-02", 123, "credits"),
    pack("2026-11-12", "4.25", "credits"), { ...pack("2026-11-12", "12.75", ""), OriginUnit: " point " }
  ];
  const paths = [];
  const runner = new Runner(dir, { gap: 0, fetcher: async url => {
    const path = new URL(url).pathname;
    paths.push(path);
    const data = path.endsWith("/get-user-resource") ? { Accounts: rows }
      : path.endsWith("/growth/tasks") ? { tasks: [] } : { data: [] };
    return Response.json({ code: 0, data });
  } });
  runner.config = () => cfg;
  runner.list = () => [a];
  runner.refreshModels = async () => ({});
  const history = runner.usageHistory;
  history.observe(cfg, a, { days: [{ ...snap, date: "2026-12-08" }] });
  const old = history.read(cfg, a);
  for (const [d, gained] of Object.entries({
    "2026-12-08": 15500, "2026-12-05": 500, "2026-12-04": 100, "2026-12-03": 280,
    "2026-11-29": 100, "2026-11-12": 17, "2026-12-14": 60
  })) old[d] = { ...old[d], gained };
  history.flush();
  await runner.refreshBoard();
  const restored = new UsageHistory(dir);
  const view = runner.boardView(), days = view.usageHistory[a.id].days;
  assert.equal(days["2026-12-08"].gained, 500);
  assert.equal(days["2026-12-08"].credit, snap.credit);
  assert.equal(days["2026-12-08"].gainReview.original, 15500);
  assert.equal(days["2026-12-08"].gainReview.status, "points");
  assert.equal(days["2026-12-05"].gained, 500);
  assert.equal(days["2026-12-05"].gainReview.status, "match");
  assert.equal(days["2026-12-04"].gained, 0, "the entire old total is explicitly identified as points");
  assert.equal(days["2026-11-12"].gained, 4.25, "use older evidence if still returned, even beyond the ledger window");
  assert.equal(days["2026-12-03"].legacyGained, 280);
  assert.equal(days["2026-12-03"].gainReview.status, "mismatch");
  assert.equal(days["2026-11-29"].legacyGained, 100);
  assert.equal(days["2026-12-14"].legacyGained, 60, "an empty recent day cannot replace old positive receipts with zero");
  assert.equal(restored.read(cfg, a)["2026-12-14"].gained, 60);
  assert.equal(days["2026-12-02"], undefined, "no invented days outside the live window");
  assert.deepEqual(restored.public(cfg, [a]), view.usageHistory);
  assert.equal(paths.filter(p => p.endsWith("/get-user-resource")).length, 1);
  assert.ok(!paths.some(p => p.endsWith("/daily-checkin")));
  assert.doesNotMatch(JSON.stringify(view), /archiveGrants|creditUnitsGained|fake-access|workbuddy#test/);
  const sandbox = { document: { addEventListener() {} } };
  runInNewContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), sandbox);
  assert.equal(sandbox.WBUsage.stats(view, a, dayRange("2026-12-01", "2026-12-17")).gained, 1000);
  rows.push(pack("2026-12-03", 260, "credit"), pack("2026-12-14", 60, "credits"));
  await runner.refreshBoard();
  const again = runner.boardView().usageHistory[a.id].days;
  assert.equal(again["2026-12-03"].gained, 280);
  assert.equal(again["2026-12-03"].legacyGained, undefined);
  assert.equal(again["2026-12-14"].gained, 60);
  assert.deepEqual(again["2026-12-08"], days["2026-12-08"]);
});

test("old credits are verified per profile; partial, empty and backfill observations cannot erase a verified total", t => {
  const dir = directory(t), store = new UsageHistory(dir), stamp = "2026-12-17T12:00:00+08:00";
  const alt = { ...person, realm: "intl", id: "intl:fixture" };
  const grant = (date, credit) => ({ at: Date.parse(date+"T10:00:00+08:00"), credit });
  for (const a of [person, alt]) {
    store.observe(config, a, { days: [snap] });
    store.read(config, a)[date].gained = 500;
  }
  const one = () => store.public(config, [person])[person.id].days[date];
  const grants = [grant(date, 450), grant(date, 50), grant("2026-12-15", 80)];
  store.observe(config, person, { grants, stamp, source: "backfill" });
  assert.equal(one().legacyGained, 500);
  store.observe(config, person, { grants, stamp });
  assert.equal(one().gained, 500);
  assert.equal(store.public(config, [alt])[alt.id].days[date].legacyGained, 500);
  store.observe(config, person, { grants: [], stamp });
  store.observe(config, person, { grants: [grant(date, 50)], stamp });
  assert.equal(one().gained, 500);
  assert.equal(store.read(config, person)["2026-12-15"].gained, 80);
  store.flush();
  const reopened = new UsageHistory(dir);
  assert.deepEqual(reopened.public(config, [person])[person.id].days[date], one());
  reopened.read(config, person)[date].gained = 15500;
  const downgraded = reopened.public(config, [person])[person.id].days[date];
  assert.equal(downgraded.legacyGained, 15500);
  assert.equal(downgraded.gainReview?.status, undefined);
});

test("missing units cannot certify old data and later credits do not undo a completed reconciliation", t => {
  const dir = directory(t), history = new UsageHistory(dir);
  const stamp = date + "T13:00:00+08:00", at = Date.parse(stamp) - 1000;
  history.observe(config, person, { days: [snap] });
  history.read(config, person)[date].gained = 550;
  const today = () => history.public(config, [person])[person.id].days[date];
  history.observe(config, person, { stamp, grants: [{ at, unit: "unknown", credit: 550 }] });
  assert.equal(today().legacyGained, 550);
  const grants = [{ at, unit: "credit", credit: 50 }, { at, unit: "point", credit: 500 }];
  history.observe(config, person, { stamp, grants });
  assert.equal(today().gained, 50);
  history.observe(config, person, { stamp, grants: [...grants, { at: at + 500, unit: "credit", credit: 30 }] });
  assert.equal(today().gained, 80);
  assert.equal(today().gainReview.status, "points");
  assert.equal(today().gainReview.counted, 50);
  assert.equal(today().gainReview.original, 550);
});

test("resolving an old amount from a shorter response does not lose later credits", t => {
  const history = new UsageHistory(directory(t)), stamp = date + "T13:00:00+08:00";
  history.observe(config, person, { days: [snap] });
  const row = history.read(config, person)[date];
  row.gained = 500;
  const grants = [500, 80].map((credit, i) => ({ at: Date.parse(stamp) - 1000 + i, unit: "credit", credit }));
  const today = () => history.public(config, [person])[person.id].days[date];
  history.observe(config, person, { stamp, grants });
  assert.equal(today().gained, 580);
  assert.equal(today().gainReview.status, "mismatch");
  history.observe(config, person, { stamp, grants: grants.slice(0, 1) });
  assert.equal(today().gained, 580);
  assert.deepEqual(today().gainReview, { original: 500, status: "match", counted: 500 });
});

test("a downgrade rewriting the original amount cannot reuse a previously counted mismatch", t => {
  const history = new UsageHistory(directory(t)), stamp = date + "T13:00:00+08:00";
  history.observe(config, person, { days: [snap] });
  history.read(config, person)[date].gained = 15500;
  history.observe(config, person, { stamp, grants: [{ at: Date.parse(stamp), credit: 500, unit: "credit" }] });
  const today = () => history.public(config, [person])[person.id].days[date];
  assert.equal(today().gainReview.counted, 500);
  history.read(config, person)[date].gained = 15500;
  assert.equal(today().legacyGained, 15500);
  assert.equal(today().gained, undefined);
  assert.equal(today().gainReview, undefined);
});
