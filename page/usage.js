// Shared by the Magpie sidebar and the standalone panel. All data comes from
// the existing read-only board snapshot; older dates are requested via hosts.
(() => {
  const DAY = 86400_000, TZ = "Asia/Shanghai", NS = "http://www.w3.org/2000/svg";
  const periods = [["today", "今日"], ["7d", "7 天"], ["30d", "一个月"], ["180d", "半年"], ["all", "全部"]];
  const periodNotes = { today: "", "7d": "按日", "30d": "按日", "180d": "按月", all: "全历史" };
  const scopeNames = { all: "全部", cn: "国内版", intl: "国际版", enterprise: "企业" };
  const shortScopeNames = { cn: "国内", intl: "国际", enterprise: "企业" };
  const labels = new Map([...periods, ["custom", "自选"]]);

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const hasSvgNs = () => typeof document.createElementNS === "function";
  const sEl = (tag, attrs = {}, text) => {
    const ns = hasSvgNs();
    const n = ns ? document.createElementNS(NS, tag) : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue;
      if (k === "class" && !ns) n.className = String(v);
      n.setAttribute(k, String(v));
    }
    if (text != null) n.textContent = text;
    return n;
  };
  const ICONS = {
    cal: [["rect", { x: 2.5, y: 4, width: 11, height: 9, rx: 1.5 }], ["path", { d: "M5.5 2.5v3m5-3v3M2.5 7h11" }]],
    chev: [["path", { d: "m4.5 6 3.5 3.5L11.5 6" }]],
    filter: [["path", { d: "M2.5 3.5h11l-4.2 5v4l-2.6-1.3V8.5z" }]],
    bars: [["path", { d: "M3 13V7m5 6V3m5 10V9" }]],
    curve: [["path", { d: "M2 11.5C4.5 11.5 5 5 8 5s3.5 5 6 3" }]]
  };
  function svg(name, size = 13, cls = "") {
    if (!hasSvgNs()) return null;
    const s = sEl("svg", { viewBox: "0 0 16 16", width: size, height: size, "aria-hidden": "true", class: cls || undefined });
    for (const [tag, attrs] of ICONS[name] || []) s.append(sEl(tag, attrs));
    return s;
  }

  const sum = a => a.reduce((s, v) => s + Math.round(v * 100), 0) / 100;
  const fmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
  const fmt0 = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
  const amount = n => n == null ? "—" : fmt.format(n);
  const gain = n => n == null ? "—" : (n > 0 ? "+" : n < 0 ? "−" : "") + fmt.format(Math.abs(n));
  const compactNum = v => {
    const a = Math.abs(v);
    if (a >= 1000) return `${(v / 1000).toFixed(a >= 100000 ? 0 : 1).replace(/\.0$/, "")}k`;
    return fmt0.format(Math.round(v));
  };
  const pctText = (part, total) => total > 0 && part != null ? `${Math.round(part * 1000 / total) / 10}%` : "";
  const accountScope = a => a.enterprise ? "enterprise" : a.realm === "intl" ? "intl" : "cn";

  let realm = "all", period = "today", chartMode = "bars", drill = null, custom = null;
  let ledgerOpen = false, auditOpen = false, accountsOpen = false, customOpen = false, narrowOpen = false, draftDates;
  let requesting = false, error = "", rangeError = "", requestTimer, afterReceipt, repaintLatest;
  let picked = new Set(), lastAttempt = "";
  let activeResizeObserver = null, chartUid = 0, lastChartWidth = 760;

  const enter = key => { realm = key; picked.clear(); drill = null; rangeError = ""; };
  const day = (n, zone) => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(n);
  const shift = (date, offset) => new Date(Date.parse(date + "T00:00:00Z") + offset * DAY).toISOString().slice(0, 10);
  const short = date => date.slice(5).replace("-", "/");
  function range(from, to) {
    const n = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
    return n > 0 && Number.isFinite(n) ? Array.from({ length: n }, (_, i) => shift(from, i)) : [];
  }
  const recentRange = (now, zone, n = 7) => {
    const last = day(now, zone);
    return range(shift(last, 1 - n), last);
  };
  const record = (view, a, date) => {
    const saved = view?.usageHistory?.[a.id]?.days?.[date];
    const live = a.usage?.incomplete || a.usage?.partialDays?.includes(date) ? undefined : a.usage?.days?.find(d => d.date === date);
    return saved && Number.isFinite(saved.credit) ? saved : live ? { ...live, ...saved } : saved;
  };
  function stats(view, a, dates, reviews) {
    let seen = 0, gainedDays = 0, legacyGainDays = 0, pendingGainDays = 0, spent = [], gained = [], count = 0, charges = 0, chargeDays = 0;
    const models = new Map();
    for (const date of dates) {
      const d = record(view, a, date);
      if (Number.isFinite(d?.gained)) { gained.push(d.gained); gainedDays++; }
      if (!a.enterprise && (Number.isFinite(d?.legacyGained) || d?.gainReview)) {
        const legacy = Number.isFinite(d.legacyGained), status = d.gainReview?.status;
        if (legacy) legacyGainDays++;
        if (legacy || status === "mismatch") pendingGainDays++;
        reviews?.push({ a, date, status, original: legacy ? d.legacyGained : d.gainReview.original, counted: d.gainReview?.counted ?? d.gained });
      }
      if (!Number.isFinite(d?.credit)) continue;
      spent.push(d.credit); count += d.count || 0; seen++;
      if (Number.isFinite(d.charges)) { charges += d.charges; chargeDays++; }
      for (const m of d.models || []) {
        const model = models.get(m.model) || { model: m.model, credits: [], count: 0 };
        model.credits.push(m.credit); model.count += m.count;
        models.set(m.model, model);
      }
    }
    return { credit: seen ? sum(spent) : null, gained: gainedDays ? sum(gained) : null, count,
      charges: chargeDays ? charges : null, chargeDays, seen, gainedDays, legacyGainDays, pendingGainDays,
      models: [...models.values()].map(m => ({ model: m.model, credit: sum(m.credits), count: m.count })) };
  }
  function teams(view, list) {
    const keys = new Set();
    return list.filter(a => {
      if (!a.enterprise) return false;
      const key = view?.usageHistory?.[a.id]?.team ?? a.id;
      if (keys.has(key)) return false;
      keys.add(key); return true;
    });
  }
  function dedupeTeamCredits(view, list) {
    const seenTeams = new Set();
    return list.filter(a => {
      if (!a.enterprise) return true;
      const key = view?.usageHistory?.[a.id]?.team ?? a.id;
      if (seenTeams.has(key)) return false;
      seenTeams.add(key); return true;
    });
  }
  function button(cls, text, click, key) {
    const b = el("button", cls, text);
    b.type = "button"; b.onclick = click;
    if (key) b.dataset.usageControl = key;
    return b;
  }
  function group(label, entries, selected, pick) {
    const g = el("div", "wb-segs");
    g.setAttribute("role", "group"); g.setAttribute("aria-label", label);
    for (const [key, text] of entries) {
      const on = key === selected;
      const b = button(`wb-seg-btn${on ? " on" : ""}`, text, () => pick(key), `${label}:${key}`);
      b.setAttribute("aria-pressed", String(on)); g.append(b);
    }
    g.onkeydown = e => {
      const buttons = [...g.children], i = buttons.indexOf(e.target);
      const step = { ArrowLeft: -1, ArrowRight: 1, Home: -i, End: buttons.length - i - 1 }[e.key];
      if (i < 0 || !Number.isFinite(step)) return;
      e.preventDefault(); buttons[(i + step + buttons.length) % buttons.length].click();
    };
    return g;
  }
  function popover(leadIcon, label, cls, key, alignEnd = false) {
    const box = el("details", `ua-pop ${cls}`), toggle = el("summary"), body = el("div", `ua-menu${alignEnd ? " align-end" : ""}`);
    toggle.dataset.usageControl = key;
    const lead = leadIcon ? svg(leadIcon, 13) : null;
    const chev = svg("chev", 11, "ua-chev");
    if (lead) toggle.append(lead);
    toggle.append(el("span", undefined, label));
    if (chev) toggle.append(chev);
    box.onkeydown = e => {
      if (e.key !== "Escape" || !box.open) return;
      e.stopPropagation(); box.open = false; toggle.focus();
    };
    box.append(toggle, body);
    return { box, body, toggle };
  }
  function splitValue(str, cls) {
    const strong = el("strong", cls);
    const idx = str.indexOf(".");
    if (idx === -1) { strong.textContent = str; return strong; }
    strong.append(el("span", undefined, str.slice(0, idx)), el("span", "ua-dec", str.slice(idx)));
    return strong;
  }
  function kpi(dotCls, label, value, unit, extra, cls = "") {
    const n = el("div", "ua-kpi"), head = el("span", "ua-kpi-head"), figures = el("div", "ua-kpi-val");
    head.append(el("i", `ua-kpi-dot ${dotCls}`), el("span", undefined, label));
    const isEmpty = value === "—";
    figures.append(splitValue(value, [cls, isEmpty ? "is-empty" : ""].filter(Boolean).join(" ")));
    if (unit && !isEmpty) figures.append(el("span", "wb-sub", unit));
    n.append(head, figures);
    if (typeof extra === "string") {
      if (extra) n.append(el("span", "wb-sub ua-kpi-sub", extra));
    } else if (Array.isArray(extra)) {
      n.append(...extra);
    }
    return n;
  }
  function card(title, caption) {
    const n = el("section", "ua-card"), head = el("div", "ua-card-head");
    head.append(el("h2", undefined, title));
    if (caption) head.append(el("span", "wb-sub", caption));
    n.append(head); return n;
  }
  function tally(rows, field) {
    const values = rows.map(r => r[field]).filter(Number.isFinite);
    return values.length ? sum(values) : null;
  }

  function gainSummary(rows, days) {
    const pending = rows.reduce((n, r) => n + r.pendingGainDays, 0);
    const amount = tally(rows, "gained");
    // Known zeroes alongside unresolved days are not a zero for the whole period.
    return { pending, value: pending && amount === 0 ? null : amount,
      complete: !pending && rows.length > 0 && rows.every(r => r.gainedDays === days) };
  }

  function gainDetails(entries, pending) {
    const fold = el("details", "ua-audit"), head = el("summary"), info = el("span", "wb-sub");
    fold.open = auditOpen;
    head.dataset.usageControl = "gain-history";
    const ok = entries.length - pending;
    if (ok) info.append(`${ok} 条已核实`);
    if (pending) info.append(ok ? " · " : "", el("span", "warn", `${pending} 条待核实`));
    const arrow = el("span", "wb-chevron", "›");
    arrow.setAttribute("aria-hidden", "true");
    const action = el("span", "action");
    head.append(el("strong", undefined, "历史入账核对"), info, action, arrow);
    fold.append(head);
    const update = () => {
      auditOpen = fold.open;
      action.textContent = auditOpen ? "收起" : "查看明细";
      if (auditOpen && fold.children.length === 1) fold.append(gainTable(entries, pending));
    };
    fold.ontoggle = update;
    update();
    return fold;
  }

  function gainTable(entries, pending) {
    const table = el("div", "lines"), labels = el("div", "entry labels");
    for (const [cls, title] of [["date", "日期"], ["who", "账号"], ["raw", "旧账原值"], ["amt", "计入积分"], ["why", "核对结果"]])
      labels.append(el("span", cls, title));
    table.append(labels);
    for (const { a, date, original, counted, status } of entries.sort((x, y) => y.date.localeCompare(x.date))) {
      const line = el("div", "entry"), who = el("span", "who", a.name), time = el("time", "date", short(date));
      time.dateTime = time.title = date;
      who.append(el("small", undefined, a.realm === "intl" ? "国际版" : "国内版"));
      const reason = status === "match" ? "积分明细一致" : status === "points" ? `已剔除 ${amount(original - counted)} 资源点`
        : status === "mismatch" ? "待核实 · 金额不符" : "待核实 · 明细不足";
      const why = el("span", "why " + (status === "match" || status === "points" ? "ok" : "warn"));
      why.append(el("i"), reason);
      const raw = el("span", "raw", amount(original)), value = el("span", "amt " + (counted == null ? "none" : "ok"), gain(counted));
      raw.setAttribute("aria-label", "旧账原值 " + amount(original));
      value.setAttribute("aria-label", counted == null ? "待核实" : `计入 ${amount(counted)} 积分`);
      line.append(time, who, raw, value, why);
      table.append(line);
    }
    if (pending) table.append(el("div", "audit-note", "待核实的旧账保留原值，暂不计入积分。有新明细时自动核对。"));
    return table;
  }

  // Unified grid-step selector: preserves 1:1 credit-per-pixel scale above & below 0
  // while positioning the zero baseline proportionally to avoid blank empty halves.
  function computeGrid(maxUp, maxDn, targetIntervals = 5) {
    const span = Math.max(1, maxUp + maxDn);
    const rawStep = span / targetIntervals;
    const mag = 10 ** Math.floor(Math.log10(rawStep));
    const norm = rawStep / mag;
    const mult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
    const step = mult * mag;
    const upTicks = maxUp > 0 ? Math.max(1, Math.ceil(maxUp / step)) : 0;
    const dnTicks = maxDn > 0 ? Math.max(1, Math.ceil(maxDn / step)) : 1;
    return { step, upTicks, dnTicks, topVal: upTicks * step, botVal: dnTicks * step };
  }

  // Fritsch-Carlson monotone cubic Bezier spline: silky curves that never overshoot 0.
  function monotonePath(pts) {
    if (!pts.length) return "";
    if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    if (pts.length === 2) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
    const n = pts.length, d = new Array(n - 1);
    for (let i = 0; i < n - 1; i++) d[i] = (pts[i + 1].y - pts[i].y) / Math.max(1e-6, pts[i + 1].x - pts[i].x);
    const m = new Array(n);
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(d[i]) < 1e-9) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], h = Math.hypot(a, b);
      if (h > 3) { const t = 3 / h; m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    let path = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
      const dx = (pts[i + 1].x - pts[i].x) / 3;
      const cp1x = pts[i].x + dx, cp1y = pts[i].y + m[i] * dx;
      const cp2x = pts[i + 1].x - dx, cp2y = pts[i + 1].y - m[i + 1] * dx;
      path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
    }
    return path;
  }

  function barPath(x, yTop, w, h, roundTop) {
    const r = Math.min(8, w / 2, Math.max(0, h - 0.5));
    const x2 = x + w, y2 = yTop + h;
    if (r < 1) return `M ${x.toFixed(1)} ${yTop.toFixed(1)} H ${x2.toFixed(1)} V ${y2.toFixed(1)} H ${x.toFixed(1)} Z`;
    if (roundTop) {
      return `M ${x.toFixed(1)} ${y2.toFixed(1)} V ${(yTop + r).toFixed(1)} Q ${x.toFixed(1)} ${yTop.toFixed(1)} ${(x + r).toFixed(1)} ${yTop.toFixed(1)} H ${(x2 - r).toFixed(1)} Q ${x2.toFixed(1)} ${yTop.toFixed(1)} ${x2.toFixed(1)} ${(yTop + r).toFixed(1)} V ${y2.toFixed(1)} Z`;
    }
    return `M ${x.toFixed(1)} ${yTop.toFixed(1)} H ${x2.toFixed(1)} V ${(y2 - r).toFixed(1)} Q ${x2.toFixed(1)} ${y2.toFixed(1)} ${(x2 - r).toFixed(1)} ${y2.toFixed(1)} H ${(x + r).toFixed(1)} Q ${x.toFixed(1)} ${y2.toFixed(1)} ${x.toFixed(1)} ${(y2 - r).toFixed(1)} Z`;
  }

  // Dual-mode pure-SVG Usage chart:
  //   1) bars  — Dynamic unified-step diverging gain/spend bars (upward spend-only for enterprise)
  //   2) curve — Smooth monotone cubic Bezier area + spline with crosshair & glowing hover dots
  function usageChart(view, creditRows, personalRows, selectedRows, hasEnterprise, base, daily, today, yesterday, activeDrill, periodKey, onPick, onClear, onMode) {
    const enterpriseOnly = personalRows.length === 0 && hasEnterprise;
    const groups = new Map();
    for (const date of base) {
      const key = daily ? date : date.slice(0, 7);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(date);
    }
    const cols = [...groups].map(([key, dates]) => {
      const spPer = creditRows.map(a => stats(view, a, dates));
      const gaPer = personalRows.map(a => stats(view, a, dates));
      const chPer = selectedRows.map(a => stats(view, a, dates));
      const credit = tally(spPer, "credit");
      const { value: gained, pending, complete: completeGain } = gainSummary(gaPer, dates.length);
      const charges = tally(chPer, "charges");
      const completeSpend = spPer.length > 0 && spPer.every(r => r.seen === dates.length);
      const delta = !enterpriseOnly && completeSpend && completeGain ? sum([gained, -credit]) : null;
      return { key, dates, sp: credit, ga: gained, charges, delta, pending };
    });

    const maxGain = enterpriseOnly ? 0 : Math.max(0, ...cols.map(c => c.ga ?? 0));
    const maxSpend = Math.max(0, ...cols.map(c => c.sp ?? 0));
    const spendVals = cols.map(c => c.sp).filter(v => v != null && v > 0);
    const avgSpend = spendVals.length > 1 ? sum(spendVals) / spendVals.length : null;
    const peakCol = cols.reduce((best, c) => (c.sp ?? -1) > (best?.sp ?? -1) ? c : best, null);
    const focusedKey = activeDrill || (periodKey === "today" ? today : null);

    const panel = el("section", "ua-card");
    const head = el("div", "ua-card-head"), titleWrap = el("div", "ua-card-title-wrap");
    const chartTitle = enterpriseOnly
      ? (daily ? `每天的消耗（近 ${base.length} 天）` : "每月的消耗")
      : (daily ? `每天的获得与消耗（近 ${base.length} 天）` : "每月的获得与消耗");
    titleWrap.append(el("h2", undefined, chartTitle));
    if (activeDrill) {
      titleWrap.append(button("ua-drill-chip", `正在查看：${activeDrill.length === 7 ? `${+activeDrill.slice(-2)} 月` : short(activeDrill)} · 返回`, onClear, "clear:date"));
    }

    const ctrl = el("div", "ua-card-controls"), legend = el("div", "ua-legend-pair");
    if (!enterpriseOnly) {
      const gTag = el("span", "ua-legend-tag"); gTag.append(el("i", "gain"), el("span", undefined, "获得"));
      legend.append(gTag);
    }
    {
      const sTag = el("span", "ua-legend-tag"); sTag.append(el("i", "spend"), el("span", undefined, "消耗"));
      legend.append(sTag);
    }
    if (avgSpend != null) {
      const aTag = el("span", "ua-legend-tag"); aTag.append(el("i", "avg"), el("span", undefined, `${daily ? "日均" : "月均"} ${compactNum(avgSpend)}`));
      legend.append(aTag);
    }

    const modeSeg = el("div", "ua-mode-segs");
    modeSeg.setAttribute("role", "group");
    modeSeg.setAttribute("aria-label", "图表视图");
    for (const [mKey, mLbl, mIcon] of [["bars", enterpriseOnly ? "消耗柱图" : "收支柱图", "bars"], ["curve", "趋势曲线", "curve"]]) {
      const mb = button(`ua-mode-btn${chartMode === mKey ? " on" : ""}`, "", () => { if (chartMode !== mKey) onMode(mKey); }, `chart-mode:${mKey}`);
      mb.setAttribute("aria-pressed", String(chartMode === mKey));
      const ic = svg(mIcon, 12);
      if (ic) mb.append(ic);
      mb.append(el("span", undefined, mLbl));
      modeSeg.append(mb);
    }
    ctrl.append(legend, modeSeg);
    head.append(titleWrap, ctrl);
    panel.append(head);

    if (!cols.length) {
      panel.append(el("p", "ua-empty", "当前区间暂无数据"));
      return panel;
    }

    const wrap = el("div", "ua-chart-wrap");
    const tip = el("div", "ua-tip");
    tip.setAttribute("role", "status");
    wrap.append(tip);

    let currentSvg = null;
    const renderSvg = widthPx => {
      if (currentSvg) currentSvg.remove?.();
      const W = Math.max(290, Math.round(widthPx || lastChartWidth || 760));
      const isNarrow = W < 460;
      const isDense = cols.length > 12;
      const uid = ++chartUid;

      const padL = isNarrow ? 42 : 56;
      const padR = isNarrow ? 10 : 18;
      const padT = 22;
      const padB = isDense ? 34 : (chartMode === "bars" ? 48 : 34);
      const plotH = isNarrow ? 182 : 212;
      const H = padT + plotH + padB;
      const plotW = Math.max(120, W - padL - padR);
      const slotW = plotW / Math.max(1, cols.length);

      const chartSvg = sEl("svg", {
        class: `ua-chart-svg${focusedKey ? " has-focus" : ""}`,
        viewBox: `0 0 ${W} ${H}`,
        width: W,
        height: H,
        role: "img",
        "aria-label": chartTitle,
        "data-chart-mode": chartMode
      });

      const defs = sEl("defs");
      const grad = (id, stops) => {
        const lg = sEl("linearGradient", { id, x1: "0", y1: "0", x2: "0", y2: "1" });
        for (const [offset, style] of stops) lg.append(sEl("stop", { offset, style }));
        return lg;
      };
      defs.append(
        grad(`ua-gb-${uid}`, [["0%", "stop-color:var(--wb-accent);stop-opacity:1"], ["100%", "stop-color:var(--wb-accent);stop-opacity:0.74"]]),
        grad(`ua-sb-${uid}`, [["0%", "stop-color:var(--ua-spend-top);stop-opacity:0.96"], ["100%", "stop-color:var(--ua-spend-bot);stop-opacity:0.78"]]),
        grad(`ua-sa-${uid}`, [["0%", "stop-color:var(--ua-spend-line);stop-opacity:0.24"], ["100%", "stop-color:var(--ua-spend-line);stop-opacity:0.01"]]),
        grad(`ua-ga-${uid}`, [["0%", "stop-color:var(--wb-accent);stop-opacity:0.26"], ["100%", "stop-color:var(--wb-accent);stop-opacity:0.02"]])
      );
      chartSvg.append(defs);

      const colX = i => padL + (i + 0.5) * slotW;
      const xLabelFor = c => daily
        ? (!isDense ? (c.key === today ? "今天" : c.key === yesterday ? "昨日" : short(c.key)) : c.key.slice(-2))
        : `${+c.key.slice(-2)} 月`;

      const showTip = (c, anchorX, anchorY, clearX = 18) => {
        if (typeof tip.replaceChildren !== "function") return;
        tip.replaceChildren();
        const fullTitle = daily
          ? (c.key === today ? `${short(c.key)} · 今天` : c.key === yesterday ? `${short(c.key)} · 昨日` : `${c.key.slice(0, 4)}/${short(c.key)}`)
          : `${c.key.slice(0, 4)} 年 ${+c.key.slice(-2)} 月`;
        const tHead = el("div", "ua-tip-head");
        tHead.append(el("span", undefined, fullTitle));
        if (peakCol && c.key === peakCol.key && cols.length > 2 && (peakCol.sp || 0) > 0) tHead.append(el("span", "ua-tip-tag", "峰值"));
        else if (focusedKey === c.key) tHead.append(el("span", "ua-tip-tag", "已筛选"));
        tip.append(tHead);

        const rowsBox = el("div", "ua-tip-rows");
        if (!enterpriseOnly) {
          const rG = el("div", "ua-tip-row"), lG = el("span", "ua-tip-lbl");
          lG.append(el("i", "gain"), el("span", undefined, c.pending ? "已核实入账" : "获得"));
          rG.append(lG, el("span", `ua-tip-val${c.ga != null ? " is-gain" : " is-muted"}`, c.ga != null ? `+${amount(c.ga)} 积分` : "—"));
          rowsBox.append(rG);
          if (c.pending) rowsBox.append(el("div", "wb-sub", `${c.pending} 条入账待核实`));
        }
        const rS = el("div", "ua-tip-row"), lS = el("span", "ua-tip-lbl");
        lS.append(el("i", "spend"), el("span", undefined, "消耗"));
        rS.append(lS, el("span", `ua-tip-val${c.sp == null ? " is-muted" : ""}`, c.sp != null ? (c.sp > 0 ? `−${amount(c.sp)} 积分` : "0 积分") : "—"));
        rowsBox.append(rS);

        if (!enterpriseOnly && c.delta != null) {
          rowsBox.append(el("div", "ua-tip-div"));
          const rN = el("div", "ua-tip-row"), lN = el("span", "ua-tip-lbl");
          lN.append(el("i", "net"), el("span", undefined, "净变化"));
          rN.append(lN, el("span", `ua-tip-val${c.delta > 0 ? " is-pos" : ""}`, `${gain(c.delta)} 积分`));
          rowsBox.append(rN);
        }
        tip.append(rowsBox);

        const meta = el("div", "ua-tip-meta");
        meta.append(
          el("span", undefined, c.charges != null ? `${fmt0.format(c.charges)} 次扣分` : ""),
          el("span", undefined, focusedKey === c.key ? "再点恢复全部" : (daily ? "点击看当天" : "点击看当月"))
        );
        tip.append(meta);
        tip.classList?.add("is-show");

        const cs = typeof getComputedStyle === "function" ? getComputedStyle(wrap) : null;
        const wrapPadL = parseFloat(cs?.paddingLeft) || 18;
        const wrapPadT = parseFloat(cs?.paddingTop) || 16;
        const tw = tip.offsetWidth || 200;
        const th = tip.offsetHeight || 110;
        const rawX = wrapPadL + anchorX;
        const placeLeft = rawX + clearX + tw > (wrap.clientWidth || W) - 8;
        const left = Math.max(8, Math.min((wrap.clientWidth || W) - tw - 8, placeLeft ? rawX - tw - clearX : rawX + clearX));
        const top = Math.max(6, Math.min((wrap.clientHeight || H) - th - 6, wrapPadT + anchorY - th * 0.45));
        tip.style.left = `${Math.round(left)}px`;
        tip.style.top = `${Math.round(top)}px`;
      };
      const hideTip = () => { tip.classList?.remove("is-show"); };

      const hitRefs = [];
      const attachNav = (hit, idx, c) => {
        hit.dataset.usageControl = `bucket:${c.key}`;
        hit.onclick = () => onPick(c.key);
        hit.addEventListener("keydown", e => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(c.key); return; }
          const step = { ArrowLeft: -1, ArrowRight: 1, Home: -idx, End: cols.length - idx - 1 }[e.key];
          if (Number.isFinite(step)) {
            e.preventDefault();
            hitRefs[(idx + step + hitRefs.length) % hitRefs.length]?.focus?.();
          }
        });
        hitRefs.push(hit);
      };

      if (chartMode === "bars") {
        const isUpwardOnly = enterpriseOnly || maxGain === 0;
        const grid = isUpwardOnly ? computeGrid(maxSpend, 0, 4) : computeGrid(maxGain, maxSpend, 5);
        const totalUnits = isUpwardOnly ? grid.topVal : (grid.topVal + grid.botVal);
        const pxPerUnit = plotH / Math.max(1, totalUnits);
        const yZero = isUpwardOnly ? (padT + plotH) : (padT + grid.topVal * pxPerUnit);

        const gridG = sEl("g", { "aria-hidden": "true" });
        const ticks = isUpwardOnly
          ? Array.from({ length: grid.upTicks + 1 }, (_, i) => i * grid.step)
          : Array.from({ length: grid.upTicks + grid.dnTicks + 1 }, (_, i) => (grid.upTicks - i) * grid.step);
        for (const v of ticks) {
          const y = yZero - v * pxPerUnit;
          const isZ = Math.abs(v) < 1e-6;
          gridG.append(sEl("line", { x1: padL, y1: y.toFixed(1), x2: padL + plotW, y2: y.toFixed(1), class: isZ ? "ua-svg-zero" : "ua-svg-grid" }));
          const lbl = isZ ? "0" : (isUpwardOnly ? compactNum(v) : (v > 0 ? `+${compactNum(v)}` : `−${compactNum(Math.abs(v))}`));
          gridG.append(sEl("text", { x: padL - 9, y: (y + 3.5).toFixed(1), "text-anchor": "end", class: isZ ? "ua-svg-axis-zero" : "ua-svg-axis-txt" }, lbl));
        }
        chartSvg.append(gridG);

        if (avgSpend != null && avgSpend > 0) {
          const yAvg = isUpwardOnly ? (yZero - avgSpend * pxPerUnit) : (yZero + avgSpend * pxPerUnit);
          chartSvg.append(sEl("line", { x1: padL, y1: yAvg.toFixed(1), x2: padL + plotW, y2: yAvg.toFixed(1), class: "ua-svg-avg", "aria-hidden": "true" }));
        }

        const barW = cols.length <= 5 ? Math.min(54, Math.max(28, slotW * 0.34))
          : cols.length <= 8 ? Math.min(40, Math.max(18, slotW * 0.44))
          : cols.length <= 14 ? Math.min(24, Math.max(14, slotW * 0.52))
          : Math.min(16, Math.max(6, slotW * 0.56));
        const showTipVals = !isDense && slotW >= 54;
        const spotW = Math.min(slotW - 4, barW + (isDense ? 8 : 24));
        const tipClearX = Math.max(18, Math.round(barW / 2) + 14);
        const colGroups = [];

        cols.forEach((c, idx) => {
          const cx = colX(idx), active = focusedKey === c.key;
          const g = sEl("g", {
            class: `ua-svg-col-group${active ? " is-active" : ""}`,
            "data-bucket": c.key,
            "data-gain-state": c.ga == null ? "none" : c.ga === 0 ? "zero" : "pos",
            "data-spend-state": c.sp == null ? "none" : c.sp === 0 ? "zero" : "pos"
          });
          g.append(sEl("rect", {
            x: (cx - spotW / 2).toFixed(1), y: padT - 6, width: spotW.toFixed(1), height: plotH + 12, rx: 10, class: "ua-svg-spot"
          }));

          let tipAnchorY = yZero;
          const gap = 1.5;
          if (isUpwardOnly) {
            if (c.sp != null) {
              if (c.sp > 0) {
                const bh = Math.max(4, c.sp * pxPerUnit), by = yZero - bh;
                g.append(sEl("path", { d: barPath(cx - barW / 2, by, barW, Math.max(2, bh - gap), true), fill: `url(#ua-sb-${uid})`, class: "ua-svg-bar ua-svg-bar-spend" }));
                if (showTipVals && bh > 12) {
                  g.append(sEl("text", { x: cx.toFixed(1), y: (by - 6).toFixed(1), "text-anchor": "middle", class: "ua-svg-bar-val is-spend" }, compactNum(c.sp)));
                }
                tipAnchorY = by + bh * 0.35;
              } else {
                g.append(sEl("rect", { x: (cx - barW / 2).toFixed(1), y: (yZero - 3).toFixed(1), width: barW.toFixed(1), height: 2, rx: 1, class: "ua-svg-bar-zero is-spend" }));
              }
            }
          } else {
            if (c.ga != null) {
              if (c.ga > 0) {
                const gh = Math.max(5, c.ga * pxPerUnit), gy = yZero - gh;
                g.append(sEl("path", { d: barPath(cx - barW / 2, gy, barW, Math.max(3, gh - gap), true), fill: `url(#ua-gb-${uid})`, class: "ua-svg-bar ua-svg-bar-gain" }));
                if (showTipVals) {
                  g.append(sEl("text", { x: cx.toFixed(1), y: Math.max(padT - 5, gy - 6).toFixed(1), "text-anchor": "middle", class: "ua-svg-bar-val is-gain" }, `+${compactNum(c.ga)}`));
                }
              } else {
                g.append(sEl("rect", { x: (cx - barW / 2).toFixed(1), y: (yZero - 3.5).toFixed(1), width: barW.toFixed(1), height: 2, rx: 1, class: "ua-svg-bar-zero is-gain" }));
              }
            }
            if (c.sp != null) {
              if (c.sp > 0) {
                const sh = Math.max(5, c.sp * pxPerUnit), sy = yZero + gap;
                g.append(sEl("path", { d: barPath(cx - barW / 2, sy, barW, Math.max(3, sh - gap), false), fill: `url(#ua-sb-${uid})`, class: "ua-svg-bar ua-svg-bar-spend" }));
                if (showTipVals) {
                  g.append(sEl("text", { x: cx.toFixed(1), y: (sy + sh + 13).toFixed(1), "text-anchor": "middle", class: "ua-svg-bar-val is-spend" }, `−${compactNum(c.sp)}`));
                }
                tipAnchorY = sy + Math.min(sh * 0.45, 70);
              } else {
                g.append(sEl("rect", { x: (cx - barW / 2).toFixed(1), y: (yZero + 1.5).toFixed(1), width: barW.toFixed(1), height: 2, rx: 1, class: "ua-svg-bar-zero is-spend" }));
              }
            }
          }

          const showLbl = !isDense || idx === 0 || idx === cols.length - 1 || (idx % 6 === 0 && idx < cols.length - 4);
          const xLblY = padT + plotH + 22;
          if (showLbl) {
            const lblTxt = xLabelFor(c);
            if (active) {
              const pw = Math.max(40, lblTxt.length * 10 + 16);
              g.append(sEl("rect", { x: (cx - pw / 2).toFixed(1), y: (xLblY - 13).toFixed(1), width: pw, height: 19, rx: 9.5, class: "ua-svg-x-pill" }));
            }
            g.append(sEl("text", { x: cx.toFixed(1), y: xLblY, "text-anchor": "middle", class: `ua-svg-x-txt${active ? " is-active" : ""}` }, lblTxt));
          }
          if (!isDense && !isUpwardOnly && c.delta != null) {
            const absN = Math.abs(c.delta);
            const valTxt = slotW < 58 ? compactNum(absN) : fmt0.format(absN);
            const signed = c.delta > 0 ? `+${valTxt}` : c.delta < 0 ? `−${valTxt}` : "0";
            g.append(sEl("text", {
              x: cx.toFixed(1), y: xLblY + 16, "text-anchor": "middle",
              class: `ua-svg-net-txt ${c.delta > 0 ? "is-pos" : "is-neg"}`
            }, slotW < 64 ? signed : `净 ${signed}`));
          }

          const spendAria = c.sp == null ? "—" : c.sp > 0 ? `−${amount(c.sp)}` : "0";
          const aria = enterpriseOnly
            ? `${xLabelFor(c)}：消耗 ${spendAria}`
            : `${xLabelFor(c)}：${c.pending ? "入账待核实 · 已核实入账" : "获得"} ${c.ga == null ? "—" : `+${amount(c.ga)}`} · 消耗 ${spendAria}${c.delta == null ? "" : ` · 净变化 ${gain(c.delta)}`}`;
          const hit = sEl("rect", {
            x: (cx - slotW / 2).toFixed(1), y: padT - 6, width: slotW.toFixed(1), height: plotH + padB,
            class: "ua-svg-hit", tabindex: "0", role: "button", "aria-pressed": String(active), "aria-label": aria
          });
          const fRing = sEl("rect", {
            x: (cx - spotW / 2).toFixed(1), y: padT - 6, width: spotW.toFixed(1), height: plotH + 12, rx: 10, class: "ua-svg-focus-ring"
          });
          const enterCol = () => {
            chartSvg.classList?.add("has-hover");
            colGroups.forEach(x => x.classList?.remove("is-hot"));
            g.classList?.add("is-hot");
            showTip(c, cx, tipAnchorY, tipClearX);
          };
          const leaveCol = () => {
            chartSvg.classList?.remove("has-hover");
            g.classList?.remove("is-hot");
            hideTip();
          };
          hit.addEventListener("mouseenter", enterCol);
          hit.addEventListener("focus", enterCol);
          hit.addEventListener("mouseleave", leaveCol);
          hit.addEventListener("blur", leaveCol);
          attachNav(hit, idx, c);
          g.append(hit, fRing);
          colGroups.push(g);
          chartSvg.append(g);
        });
      } else {
        const maxVal = Math.max(1, maxSpend, maxGain);
        const grid = computeGrid(maxVal, 0, 4);
        const pxPerUnit = plotH / Math.max(1, grid.topVal);
        const yBase = padT + plotH;
        const yOf = v => yBase - v * pxPerUnit;

        const gridG = sEl("g", { "aria-hidden": "true" });
        for (let i = 0; i <= grid.upTicks; i++) {
          const v = i * grid.step, y = yOf(v);
          gridG.append(sEl("line", { x1: padL, y1: y.toFixed(1), x2: padL + plotW, y2: y.toFixed(1), class: i === 0 ? "ua-svg-zero" : "ua-svg-grid" }));
          gridG.append(sEl("text", { x: padL - 9, y: (y + 3.5).toFixed(1), "text-anchor": "end", class: i === 0 ? "ua-svg-axis-zero" : "ua-svg-axis-txt" }, i === 0 ? "0" : compactNum(v)));
        }
        chartSvg.append(gridG);

        if (avgSpend != null && avgSpend > 0) {
          const yAvg = yOf(avgSpend);
          chartSvg.append(sEl("line", { x1: padL, y1: yAvg.toFixed(1), x2: padL + plotW, y2: yAvg.toFixed(1), class: "ua-svg-avg", "aria-hidden": "true" }));
        }

        const buildSegments = getter => {
          const segs = []; let cur = [];
          cols.forEach((c, idx) => {
            const v = getter(c);
            if (v != null) cur.push({ x: colX(idx), y: yOf(v), v, idx, c });
            else if (cur.length) { segs.push(cur); cur = []; }
          });
          if (cur.length) segs.push(cur);
          return segs;
        };
        const drawSeries = (segs, areaFill, lineCls) => {
          const g = sEl("g", { "aria-hidden": "true", "data-series": lineCls });
          for (const seg of segs) {
            if (seg.length >= 2) {
              const lineD = monotonePath(seg);
              const areaD = `${lineD} L ${seg.at(-1).x.toFixed(1)} ${yBase.toFixed(1)} L ${seg[0].x.toFixed(1)} ${yBase.toFixed(1)} Z`;
              g.append(sEl("path", { d: areaD, fill: areaFill, class: `ua-svg-area ${lineCls}` }));
              g.append(sEl("path", { d: lineD, class: `ua-svg-curve ${lineCls}` }));
            }
            const isPartial = seg.length < cols.length;
            for (let pi = 0; pi < seg.length; pi++) {
              const pt = seg[pi];
              if (!isDense || seg.length === 1 || (isPartial && (pi === 0 || pi === seg.length - 1))) {
                g.append(sEl("circle", { cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: isDense ? 3.2 : 4, class: `ua-svg-node ${lineCls}` }));
              }
            }
          }
          chartSvg.append(g);
        };

        drawSeries(buildSegments(c => c.sp), `url(#ua-sa-${uid})`, "is-spend");
        if (!enterpriseOnly && maxGain > 0) drawSeries(buildSegments(c => c.ga), `url(#ua-ga-${uid})`, "is-gain");

        const hoverLayer = sEl("g", { "aria-hidden": "true" });
        const crosshair = sEl("line", { x1: 0, y1: padT, x2: 0, y2: yBase, class: "ua-svg-crosshair", opacity: "0" });
        const spHalo = sEl("circle", { r: 10, class: "ua-svg-halo is-spend", opacity: "0" });
        const spDot = sEl("circle", { r: 5, class: "ua-svg-node is-spend", opacity: "0" });
        const gaHalo = sEl("circle", { r: 10, class: "ua-svg-halo is-gain", opacity: "0" });
        const gaDot = sEl("circle", { r: 5, class: "ua-svg-node is-gain", opacity: "0" });
        hoverLayer.append(crosshair, spHalo, spDot, gaHalo, gaDot);
        chartSvg.append(hoverLayer);

        const focusPoint = (c, idx) => {
          const cx = colX(idx);
          crosshair.setAttribute("x1", cx.toFixed(1)); crosshair.setAttribute("x2", cx.toFixed(1)); crosshair.setAttribute("opacity", "1");
          let anchorY = padT + plotH * 0.4;
          if (c.sp != null) {
            const sy = yOf(c.sp);
            spHalo.setAttribute("cx", cx.toFixed(1)); spHalo.setAttribute("cy", sy.toFixed(1)); spHalo.setAttribute("opacity", "1");
            spDot.setAttribute("cx", cx.toFixed(1)); spDot.setAttribute("cy", sy.toFixed(1)); spDot.setAttribute("opacity", "1");
            anchorY = sy;
          } else { spHalo.setAttribute("opacity", "0"); spDot.setAttribute("opacity", "0"); }
          if (!enterpriseOnly && c.ga != null) {
            const gy = yOf(c.ga);
            gaHalo.setAttribute("cx", cx.toFixed(1)); gaHalo.setAttribute("cy", gy.toFixed(1)); gaHalo.setAttribute("opacity", "1");
            gaDot.setAttribute("cx", cx.toFixed(1)); gaDot.setAttribute("cy", gy.toFixed(1)); gaDot.setAttribute("opacity", "1");
            anchorY = Math.min(anchorY, gy);
          } else { gaHalo.setAttribute("opacity", "0"); gaDot.setAttribute("opacity", "0"); }
          showTip(c, cx, anchorY, 18);
        };
        const clearPoint = () => {
          crosshair.setAttribute("opacity", "0");
          spHalo.setAttribute("opacity", "0"); spDot.setAttribute("opacity", "0");
          gaHalo.setAttribute("opacity", "0"); gaDot.setAttribute("opacity", "0");
          hideTip();
        };

        cols.forEach((c, idx) => {
          const cx = colX(idx), active = focusedKey === c.key;
          const showLbl = !isDense || idx === 0 || idx === cols.length - 1 || (idx % 6 === 0 && idx < cols.length - 4);
          const xLblY = padT + plotH + 22;
          if (showLbl) {
            const lblTxt = xLabelFor(c);
            if (active) {
              const pw = Math.max(40, lblTxt.length * 10 + 16);
              chartSvg.append(sEl("rect", { x: (cx - pw / 2).toFixed(1), y: (xLblY - 13).toFixed(1), width: pw, height: 19, rx: 9.5, class: "ua-svg-x-pill" }));
            }
            chartSvg.append(sEl("text", { x: cx.toFixed(1), y: xLblY, "text-anchor": "middle", class: `ua-svg-x-txt${active ? " is-active" : ""}` }, lblTxt));
          }
          const spendAria = c.sp == null ? "—" : c.sp > 0 ? `−${amount(c.sp)}` : "0";
          const aria = enterpriseOnly
            ? `${xLabelFor(c)}：消耗 ${spendAria}`
            : `${xLabelFor(c)}：${c.pending ? "入账待核实 · 已核实入账" : "获得"} ${c.ga == null ? "—" : `+${amount(c.ga)}`} · 消耗 ${spendAria}`;
          const hit = sEl("rect", {
            x: (cx - slotW / 2).toFixed(1), y: padT - 6, width: slotW.toFixed(1), height: plotH + padB,
            class: "ua-svg-hit", tabindex: "0", role: "button", "aria-pressed": String(active), "aria-label": aria
          });
          hit.addEventListener("mouseenter", () => focusPoint(c, idx));
          hit.addEventListener("focus", () => focusPoint(c, idx));
          hit.addEventListener("mouseleave", clearPoint);
          hit.addEventListener("blur", clearPoint);
          attachNav(hit, idx, c);
          chartSvg.append(hit);
        });
      }

      currentSvg = chartSvg;
      if (typeof wrap.prepend === "function") wrap.prepend(chartSvg);
      else wrap.append(chartSvg);
    };

    renderSvg(lastChartWidth);
    if (activeResizeObserver) { activeResizeObserver.disconnect(); activeResizeObserver = null; }
    if (typeof ResizeObserver === "function") {
      activeResizeObserver = new ResizeObserver(entries => {
        if (!wrap.isConnected) return;
        const w = entries[0]?.contentRect?.width;
        if (!w || w < 100) return;
        const nextW = Math.round(w);
        if (Math.abs(nextW - lastChartWidth) >= 2 || currentSvg?.getAttribute("width") !== String(nextW)) {
          lastChartWidth = nextW;
          renderSvg(nextW);
        }
      });
      activeResizeObserver.observe(wrap);
    } else if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!wrap.isConnected || !wrap.clientWidth) return;
        const padX = (parseFloat(getComputedStyle(wrap).paddingLeft) || 18) * 2;
        const nextW = Math.max(290, Math.round(wrap.clientWidth - padX));
        lastChartWidth = nextW;
        renderSvg(nextW);
      });
    }
    panel.append(wrap);

    const foot = el("div", "ua-chart-foot"), stRow = el("div", "ua-chart-stats");
    if (peakCol && (peakCol.sp || 0) > 0) {
      const pLbl = daily ? (peakCol.key === today ? "今天" : short(peakCol.key)) : `${+peakCol.key.slice(-2)} 月`;
      const s1 = el("span", "ua-chart-stat");
      s1.append("峰值 ", el("strong", undefined, `${pLbl} −${amount(peakCol.sp)}`));
      stRow.append(s1);
    }
    if (avgSpend != null) {
      const s2 = el("span", "ua-chart-stat");
      s2.append(daily ? "日均消耗 " : "月均消耗 ", el("strong", undefined, amount(avgSpend)));
      stRow.append(s2);
    }
    foot.append(stRow, el("span", undefined, daily ? "点击柱子筛选当天" : "点击月柱筛选当月"));
    panel.append(foot);
    return panel;
  }

  function rankRow({ badge, badgeCls, name, tag, mono, value, pct, infoLeft, infoRight, scale, tone, choose, active, key }) {
    const row = choose ? button("ua-rank-row", "", choose, key) : el("div", "ua-rank-row");
    if (choose) row.setAttribute("aria-pressed", String(active));
    const line = el("span", "ua-rank-line"), idBox = el("span", "ua-rank-id"), nums = el("span", "ua-rank-nums");
    if (badge != null) idBox.append(el("span", badgeCls, badge));
    idBox.append(el("span", `ua-rank-title${mono ? " is-mono" : ""}`, name));
    if (tag) idBox.append(el("span", "ua-scope-tag", tag));
    nums.append(el("strong", undefined, value == null ? "暂未更新" : `${amount(value)} 积分`));
    if (pct) nums.append(el("span", "ua-rank-pct", pct));
    line.append(idBox, nums);
    const track = el("span", "ua-rank-track"), fill = el("i", tone);
    fill.style.width = `${value > 0 ? value * 100 / scale : 0}%`;
    track.append(fill);
    const meta = el("span", "ua-rank-meta");
    meta.append(el("span", undefined, infoLeft));
    if (infoRight) meta.append(el("span", undefined, infoRight));
    row.append(line, track, meta);
    return row;
  }

  function render(rows, view, now, onHistory) {
    const root = el("div", "ua-view"), zone = TZ, last7 = recentRange(now, zone), today = last7.at(-1), yesterday = last7.at(-2);
    const availableScopes = ["cn", "intl", "enterprise"].filter(key => rows.some(a => accountScope(a) === key));
    if (realm !== "all" && !availableScopes.includes(realm)) {
      realm = availableScopes.includes("enterprise") && realm === "cn" ? "enterprise" : "all";
      picked.clear(); drill = null;
    }
    const combined = realm === "all" && availableScopes.length > 1;
    const scopedRows = rows.filter(a => realm === "all" || accountScope(a) === realm);
    const multiEntRealms = new Set(rows.filter(a => a.enterprise).map(a => a.realm)).size > 1;
    const scopeTagOf = a => a.enterprise
      ? (multiEntRealms ? (a.realm === "intl" ? "国际企业" : "国内企业") : "企业")
      : (a.realm === "intl" ? "国际" : "国内");
    const accountLabel = a => {
      if (a.enterprise) {
        if (multiEntRealms) return `${a.name} · ${a.realm === "intl" ? "国际企业" : "国内企业"}`;
        return combined ? `${a.name} · 企业` : a.name;
      }
      return combined ? `${a.name} · ${a.realm === "intl" ? "国际版" : "国内版"}` : a.name;
    };
    picked = new Set([...picked].filter(id => scopedRows.some(a => a.id === id)));
    const selected = picked.size ? scopedRows.filter(a => picked.has(a.id)) : scopedRows;
    const creditAccounts = dedupeTeamCredits(view, selected);
    const creditIds = new Set(creditAccounts.map(a => a.id));
    const personalSelected = selected.filter(a => !a.enterprise);
    const enterpriseSelected = selected.filter(a => a.enterprise);
    const enterpriseOnly = enterpriseSelected.length > 0 && personalSelected.length === 0;
    const hasEnterprise = enterpriseSelected.length > 0;
    const state = view?.usageBackfill;
    if (requesting && (state?.busy || (view?.request?.action === "usage-history" && view.request.id !== afterReceipt))) {
      requesting = false; clearTimeout(requestTimer);
      if (view?.request?.action === "usage-history" && view.request.ok === false)
        error = "历史用量请求未送达，请稍后重试。";
    }
    const busy = !!state?.busy || requesting;
    const savedDays = () => [...new Set([...last7, ...selected.flatMap(a =>
      Object.keys(view?.usageHistory?.[a.id]?.days || {}))])].sort();
    const datesOf = () => {
      if (period === "today") return [today];
      if (period === "30d") return recentRange(now, zone, 30);
      if (period === "180d") return recentRange(now, zone, 180);
      if (period === "custom" && custom) return range(...custom);
      if (period === "all") return range(savedDays()[0], today);
      return last7;
    };
    const currentFilter = () => ({ from: period === "all" ? shift(today, -179) : datesOf()[0], to: datesOf().at(-1) });
    const targetRows = selected;
    const isLong = () => ["30d", "180d", "all", "custom"].includes(period) && currentFilter().from < last7[0];
    const repaint = () => {
      if (!root.isConnected) return;
      const control = document.activeElement?.dataset?.usageControl;
      root.replaceWith(render(rows, view, now, onHistory));
      if (control) [...document.querySelectorAll("[data-usage-control]")].find(n => n.dataset.usageControl === control && n.getClientRects?.().length)?.focus({ preventScroll: true });
    };
    async function request(force = false) {
      if (!onHistory || busy || requesting || !targetRows.length || !isLong()) return;
      const { from, to } = currentFilter(), end = to < today ? to : shift(today, -1);
      if (from > end) return;
      const accounts = targetRows.map(a => a.id);
      const days = range(from, end);
      if (!targetRows.some(a => stats(view, a, days).seen < days.length)) return;
      const key = JSON.stringify([from, end, accounts]);
      if (!force && key === lastAttempt) return;
      lastAttempt = key; requesting = true; error = "";
      afterReceipt = view?.request?.id;
      requestTimer = setTimeout(() => { requesting = false; repaintLatest?.(); }, 12_000);
      try { await onHistory({ from, to: end, accounts }); }
      catch { requesting = false; clearTimeout(requestTimer); error = "历史用量请求未送达，请稍后重试。"; repaintLatest?.(); }
    }
    const pickPeriod = key => {
      if (key === "custom" && !custom) return;
      period = key; drill = null; error = ""; accountsOpen = false; narrowOpen = false;
      request(); repaint();
    };
    const pickAccount = (id, multi) => {
      if (multi) {
        if (!picked.size) picked = new Set(scopedRows.map(a => a.id));
        if (picked.has(id)) picked.delete(id); else picked.add(id);
        if (picked.size === scopedRows.length) picked.clear();
      } else if (picked.size === 1 && picked.has(id)) picked.clear();
      else picked = new Set([id]);
      repaint();
    };
    const applyCustomRange = (fromVal, toVal, reopen) => {
      const n = Math.round((Date.parse(toVal) - Date.parse(fromVal)) / DAY) + 1;
      if (!(n > 0 && n <= 366) || toVal > today) {
        rangeError = "请选择有效日期，每次最多 366 天。";
        reopen(); repaint(); return;
      }
      rangeError = ""; custom = [fromVal, toVal]; customOpen = false; narrowOpen = false;
      pickPeriod("custom");
    };
    const buildCustomFields = (reopen, suffix) => {
      const fields = el("div", "ua-date-fields");
      const from = el("input", "ua-date-input"), to = el("input", "ua-date-input");
      from.type = to.type = "date";
      from.value = draftDates?.[0] ?? custom?.[0] ?? last7[0];
      to.value = draftDates?.[1] ?? custom?.[1] ?? today;
      from.max = to.max = today;
      from.oninput = to.oninput = () => { draftDates = [from.value, to.value]; };
      const when = (text, input) => { const l = el("label", "ua-date-label", text); l.append(input); return l; };
      fields.append(when("开始日期", from), when("结束日期", to));
      const actions = el("div", "ua-menu-actions");
      actions.append(
        button("ua-btn-sm", "近 7 天", () => { customOpen = false; narrowOpen = false; rangeError = ""; pickPeriod("7d"); }, `period:reset${suffix}`),
        button("ua-btn-sm primary", "应用区间", () => applyCustomRange(from.value, to.value, reopen), `period:apply${suffix}`)
      );
      return [fields, ...(rangeError ? [el("span", "ua-error", rangeError)] : []), actions];
    };

    const base = datesOf(), daily = period !== "all" && period !== "180d" && (period !== "custom" || base.length <= 31);
    if (drill && !(period === "today" ? last7 : base).some(d => d.startsWith(drill))) drill = null;
    const slice = drill ? (period === "today" ? last7 : base).filter(d => d.startsWith(drill)) : base;
    const reviews = [];
    const statsRows = selected.map(a => ({ ...stats(view, a, slice, reviews), a, countsCredit: creditIds.has(a.id) }));
    const creditStats = statsRows.filter(r => r.countsCredit);
    const personalStats = statsRows.filter(r => !r.a.enterprise);
    const spent = tally(creditStats, "credit");
    const { value: earned, pending, complete: hasGainCoverage } = gainSummary(personalStats, slice.length);
    const charged = tally(statsRows, "charges");
    const hasSpendCoverage = creditStats.length > 0 && creditStats.every(r => r.seen === slice.length);
    const hasChargeCoverage = statsRows.length > 0 && statsRows.every(r => r.chargeDays === slice.length);
    const net = !enterpriseOnly && hasSpendCoverage && hasGainCoverage ? sum([earned, -spent]) : null;
    root.setAttribute("aria-busy", String(busy));

    // --- Unified Command Toolbar ---
    const bar = el("div", "ua-toolbar"), left = el("div", "ua-toolbar-left");
    if (availableScopes.length > 1) {
      const scopeEntries = [["all", "全部"], ...availableScopes.map(k => [k, scopeNames[k]])];
      left.append(group("选择范围", scopeEntries, realm, key => {
        realm = key; picked.clear(); drill = null; error = ""; rangeError = ""; accountsOpen = false; repaint();
      }));
    }

    const customText = period === "custom" && custom
      ? (custom[0] === custom[1] ? short(custom[0]) : `${short(custom[0])}–${short(custom[1])}`)
      : "自选";

    const timeGroup = el("div", "ua-time-group ua-period-wide");
    timeGroup.setAttribute("role", "group");
    timeGroup.setAttribute("aria-label", "时间周期");
    const presetButtons = [];
    for (const [key, text] of periods) {
      const on = key === period && !drill;
      const b = button(`wb-seg-btn${on ? " on" : ""}`, text, () => pickPeriod(key), `时间周期:${key}`);
      b.setAttribute("aria-pressed", String(on));
      presetButtons.push(b);
      timeGroup.append(b);
    }
    timeGroup.onkeydown = e => {
      const i = presetButtons.indexOf(e.target);
      const step = { ArrowLeft: -1, ArrowRight: 1, Home: -i, End: presetButtons.length - i - 1 }[e.key];
      if (i < 0 || !Number.isFinite(step)) return;
      e.preventDefault(); presetButtons[(i + step + presetButtons.length) % presetButtons.length].click();
    };
    timeGroup.append(el("span", "ua-time-sep"));
    const bounds = popover("cal", customText, "ua-custom", "period:custom", true);
    bounds.box.dataset.active = String(period === "custom");
    bounds.box.open = customOpen;
    bounds.box.addEventListener("toggle", () => { if (bounds.box.isConnected) customOpen = bounds.box.open; });
    bounds.body.append(el("div", "ua-menu-title", "自定义起止日期"),
      ...buildCustomFields(() => { customOpen = true; }, ""));
    timeGroup.append(bounds.box);
    left.append(timeGroup);

    const narrowLabel = period === "custom" ? customText : (labels.get(period) || "周期");
    const narrow = popover("cal", narrowLabel, "ua-period-narrow", "period:menu");
    narrow.box.dataset.active = "true";
    narrow.box.open = narrowOpen;
    narrow.box.addEventListener("toggle", () => { if (narrow.box.isConnected) narrowOpen = narrow.box.open; });
    narrow.body.append(el("div", "ua-menu-title", "选择统计周期"));
    for (const [k, label] of periods) {
      const item = button("ua-menu-choice", "", () => { narrow.box.open = false; pickPeriod(k); }, "mobile-period:" + k);
      item.append(el("span", undefined, label), el("span", "wb-sub", k === "today" ? short(today) : periodNotes[k]));
      item.setAttribute("aria-pressed", String(k === period && !drill));
      narrow.body.append(item);
    }
    narrow.body.append(el("hr"), el("div", "ua-menu-title", "自定义起止日期"),
      ...buildCustomFields(() => { narrowOpen = true; }, ":narrow"));
    left.append(narrow.box);

    if (scopedRows.length > 1) {
      const pop = popover("filter", picked.size ? `已选 ${picked.size} 个账号` : `全部账号 (${scopedRows.length})`, "ua-accounts", "accounts:menu");
      pop.box.dataset.active = String(picked.size > 0);
      pop.box.open = accountsOpen;
      pop.box.addEventListener("toggle", () => { if (pop.box.isConnected) accountsOpen = pop.box.open; });
      pop.body.append(el("div", "ua-menu-title", "筛选账号"));
      for (const a of scopedRows) {
        const checkbox = el("input"); checkbox.type = "checkbox";
        checkbox.checked = !picked.size || picked.has(a.id); checkbox.dataset.usageControl = "account:" + a.id;
        checkbox.disabled = picked.size === 1 && picked.has(a.id);
        checkbox.onchange = () => { accountsOpen = true; pickAccount(a.id, true); };
        const l = el("label", "ua-check-row"); l.append(checkbox, el("span", undefined, accountLabel(a))); pop.body.append(l);
      }
      if (picked.size) {
        pop.body.append(el("hr"), button("ua-menu-choice", "恢复全部账号", () => { picked.clear(); accountsOpen = false; repaint(); }, "clear:accounts"));
      }
      left.append(pop.box);
    }
    bar.append(left, el("span", "wb-sub ua-range", `${slice[0] === slice.at(-1) ? short(slice[0]) : short(slice[0]) + "–" + short(slice.at(-1))} · ${zone === TZ ? "北京时间" : zone}`));
    root.append(bar);

    // Actionable status bar (factual state + retry button only; internal caveats live in DEFENSIVE_NOTES.txt)
    const missing = creditStats.reduce((s, r) => s + slice.length - r.seen, 0);
    if (busy || error || state?.storage || state?.failed || missing) {
      const notes = [
        busy ? "正在补读历史用量…" : error || (state?.failed ? "部分历史用量读取失败" : ""),
        missing ? `部分日期缺少账单（缺 ${missing} 个账号·日）` : "",
        state?.storage ? "本地账本无法保存" : ""
      ].filter(Boolean);
      const note = el("div", "ua-banner"), noteLeft = el("span", "ua-banner-left");
      note.setAttribute("role", "status");
      noteLeft.append(el("i", "ua-banner-dot"), el("span", undefined, notes.join(" · ")));
      note.append(noteLeft);
      if (!busy && onHistory && isLong() && (missing || error || state?.failed))
        note.append(button("ua-banner-btn", "补读历史", () => { request(true); repaint(); }, "history:retry"));
      root.append(note);
    }

    // --- 4-Column Elevated KPI Strip ---
    const kpis = el("section", "ua-kpis");
    kpis.setAttribute("aria-label", "统计汇总指标");
    const prefix = drill ? (drill.length === 7 ? `${+drill.slice(-2)} 月` : short(drill)) : period === "7d" ? "近 7 天" : labels.get(period);
    const scopeParts = [["cn", "m-cn"], ["intl", "m-intl"], ["enterprise", "m-ent"]]
      .filter(([k]) => creditStats.some(r => accountScope(r.a) === k))
      .map(([k, cls]) => ({ k, cls, label: shortScopeNames[k], val: tally(creditStats.filter(r => accountScope(r.a) === k), "credit") }));

    let spendExtra;
    if (scopeParts.length > 1) {
      const extras = [];
      if (spent > 0) {
        const mBar = el("div", "ua-mix-bar");
        for (const p of scopeParts) {
          if (!(p.val > 0)) continue;
          const seg = el("span", p.cls); seg.style.flexGrow = String(p.val); mBar.append(seg);
        }
        extras.push(mBar);
      }
      const mTags = el("div", "ua-mix-tags");
      for (const p of scopeParts) {
        const tag = el("span", "ua-mix-tag");
        tag.append(el("i", p.cls), el("span", undefined, `${p.label} ${amount(p.val)}`));
        mTags.append(tag);
      }
      extras.push(mTags);
      spendExtra = extras;
    } else if (enterpriseOnly) {
      spendExtra = slice.length > 1 && hasSpendCoverage ? `日均 ${amount(spent / slice.length)}` : `${creditStats.length} 个企业`;
    } else {
      spendExtra = slice.length > 1 && hasSpendCoverage ? `日均 ${amount(spent / slice.length)}` : `${selected.length} 个账号`;
    }

    const gainSub = enterpriseOnly ? "无每日入账"
      : pending ? [el("span", "wb-sub ua-kpi-sub warn", `${earned == null ? "有" : "另有"} ${pending} 条入账待核实`)]
      : hasGainCoverage && slice.length > 1 ? `日均 ${gain(earned / slice.length)}`
      : hasGainCoverage ? "签到、成长与活动" : "";
    const netSub = pending ? "待全部核实后计算" : net == null ? "" : net > 0 ? "净增" : net < 0 ? "净耗" : "收支平衡";
    const chargeSub = hasChargeCoverage && charged > 0 && !hasEnterprise ? `均次 ${amount(spent / charged)} 积分` : "";

    kpis.append(
      kpi("spend", `${prefix}消耗${scopeParts.length > 1 ? "合计" : ""}`, amount(spent), "积分", spendExtra),
      kpi("gain", pending ? "已核实入账" : `${prefix}获得`, gain(earned), "积分", gainSub, earned != null ? "wb-gain" : ""),
      kpi("net", "净变化", gain(net), "积分", netSub, net > 0 ? "is-pos" : ""),
      kpi("req", "扣分请求", amount(charged), "次", chargeSub)
    );

    if (reviews.length) kpis.append(gainDetails(reviews, pending));
    root.append(kpis, usageChart(
      view, creditAccounts, personalSelected, selected, hasEnterprise, period === "today" ? last7 : base, daily, today, yesterday, drill, period,
      key => {
        if (period === "today" && !drill && key === today) { pickPeriod("7d"); return; }
        drill = drill === key ? null : key;
        repaint();
      },
      () => { drill = null; repaint(); },
      nextMode => { chartMode = nextMode; repaint(); }
    ));

    // --- Two-Column Rankings ---
    const ranks = el("div", "ua-split");
    const accountRank = card("账号消耗排行", "点击账号可筛选");
    const modelRank = card("模型消耗排行");
    const scale = Math.max(1, ...statsRows.map(r => r.credit ?? 0));
    for (const r of statsRows.slice().sort((a, b) => (b.credit ?? -1) - (a.credit ?? -1))) {
      const balRight = Number.isFinite(r.a.balance?.balance) ? `剩余 ${amount(r.a.balance.balance)} 积分` : "";
      const sc = accountScope(r.a);
      const avCls = `ua-rank-avatar${sc === "enterprise" ? " is-ent" : sc === "intl" ? " is-intl" : ""}`;
      const tone = sc === "enterprise" ? "is-model" : sc === "intl" ? "is-intl" : "is-acct";
      accountRank.append(rankRow({
        badge: Array.from(r.a.name || "?")[0],
        badgeCls: avCls,
        name: r.a.name,
        tag: combined || multiEntRealms ? scopeTagOf(r.a) : "",
        value: r.credit,
        pct: r.countsCredit ? pctText(r.credit, spent) : "",
        infoLeft: `${r.count} 次请求`,
        infoRight: balRight,
        scale,
        tone,
        choose: () => pickAccount(r.a.id, false),
        active: picked.has(r.a.id),
        key: "rank:" + r.a.id
      }));
    }
    if (!statsRows.length) accountRank.append(el("p", "ua-empty", "暂无账号"));

    const models = new Map();
    for (const r of statsRows) for (const m of r.models) {
      const previous = models.get(m.model) || { model: m.model, credit: 0, count: 0 };
      models.set(m.model, { model: m.model, credit: sum([previous.credit, m.credit]), count: previous.count + m.count });
    }
    const topModels = [...models.values()].filter(m => m.credit > 0).sort((a, b) => b.credit - a.credit).slice(0, 10);
    const modelTotal = sum(topModels.map(m => m.credit));
    topModels.forEach((m, i) => modelRank.append(rankRow({
      badge: String(i + 1),
      badgeCls: `ua-rank-idx${i === 0 ? " is-top" : ""}`,
      name: m.model,
      mono: true,
      value: m.credit,
      pct: pctText(m.credit, modelTotal),
      infoLeft: `${m.count} 次请求`,
      infoRight: m.count > 0 ? `均次 ${amount(m.credit / m.count)} 积分` : "",
      scale: topModels[0].credit,
      tone: "is-model"
    })));
    if (!topModels.length) modelRank.append(el("p", "ua-empty", "当前区间暂无模型消耗"));
    ranks.append(accountRank, modelRank); root.append(ranks);

    // --- Recent Deductions ---
    const visibleDates = new Set(slice), entries = selected.flatMap(a => (a.usage?.recent || [])
      .filter(r => visibleDates.has(day(r.at, zone))).map(r => ({ ...r, name: accountLabel(a) }))).sort((a, b) => b.at - a.at).slice(0, 50);
    const ledger = el("details", "ua-card ua-ledger"); ledger.open = ledgerOpen;
    ledger.addEventListener("toggle", () => { if (ledger.isConnected) ledgerOpen = ledger.open; });
    const ledgerHead = el("summary", "wb-alert-bar ua-ledger-head");
    const chevron = el("span", "wb-chevron", "›");
    chevron.setAttribute("aria-hidden", "true");
    ledgerHead.append(el("span", "wb-label", `最近扣分明细 · ${entries.length} 条`),
      el("span", "wb-sub ua-ledger-scope", isLong() ? "近 7 天" : prefix), chevron);
    ledgerHead.dataset.usageControl = "ledger";
    ledger.append(ledgerHead);
    if (!entries.length) {
      ledger.append(el("p", "ua-empty", "当前没有扣分明细"));
    } else {
      for (const entry of entries) {
        const line = el("div", "ua-ledger-row");
        line.append(
          el("time", "wb-sub", new Intl.DateTimeFormat("zh-CN", { timeZone: zone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(entry.at)),
          el("strong", undefined, `−${amount(entry.credit)}`),
          el("span", "ua-ledger-model", entry.model),
          el("span", "wb-sub ua-ledger-acct", entry.name)
        );
        ledger.append(line);
      }
    }
    root.append(ledger);
    repaintLatest = repaint;
    return root;
  }

  document.addEventListener("click", e => {
    for (const pop of document.querySelectorAll(".ua-pop[open]")) if (!e.composedPath().includes(pop)) pop.open = false;
  });
  globalThis.WBUsage = { render, enter, stats, recentRange, teams, amount };
})();
