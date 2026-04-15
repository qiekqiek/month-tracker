// @ts-nocheck
import { Plugin, TFile, moment } from 'obsidian';

export default class MonthTrackerPlugin extends Plugin {
    private fileCache: TFile[] = [];

    async onload() {
        this.fileCache = this.app.vault.getMarkdownFiles();

        this.registerEvent(this.app.vault.on('create', (file) => {
            if (file instanceof TFile && file.extension === 'md') this.fileCache.push(file);
        }));
        this.registerEvent(this.app.vault.on('delete', (file) => {
            if (file instanceof TFile && file.extension === 'md') {
                this.fileCache = this.fileCache.filter(f => f.path !== file.path);
            }
        }));

        this.registerMarkdownCodeBlockProcessor("month-timeline", async (source, el, ctx) => {
            el.empty();
            
            const currentFilePath = ctx.sourcePath;
            const currentFile = this.app.vault.getAbstractFileByPath(currentFilePath);
            if (!(currentFile instanceof TFile)) return;

            const cache = this.app.metadataCache.getFileCache(currentFile);
            const frontmatter = cache?.frontmatter || {};
            const monthStr = frontmatter['月记'];
            if (!monthStr) return;

            const MS_MIN = 60000;
            const MS_DAY = 86400000;

            const CONFIG = {
                CATEGORIES: ["学习", "工作", "生活", "娱乐", "睡觉"],
                ICONS: { "学习": "📚", "工作": "💼", "生活": "🏠", "娱乐": "🎮", "睡觉": "💤", "未记录": "空" },
                COLORS: {
                    "学习": frontmatter["学习颜色"] || "#16c60c", "工作": frontmatter["工作颜色"] || "#91931a",
                    "生活": frontmatter["生活颜色"] || "#d0d926", "娱乐": frontmatter["娱乐颜色"] || "#d92647", "睡觉": frontmatter["睡觉颜色"] || "#00bcf2",
                    "未记录": "#888888" 
                },
                FOLDER: "2-输出/📅日记",
                BIG_SLEEP_LIMIT: 180,
                READ_BACK_DAYS: 2,
                READ_FORWARD_DAYS: 5
            };

            const holidayFile = this.app.metadataCache.getFirstLinkpathDest("节假日", "");
            let restSet = new Set();
            let workSet = new Set();
            
            if (holidayFile instanceof TFile) {
                const hCache = this.app.metadataCache.getFileCache(holidayFile);
                const hFm = hCache?.frontmatter || {};
                const parseDates = (arr) => [arr].flat().filter(v => v).map(v => {
                    if (typeof v === 'string') return v;
                    const d = new Date(v);
                    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                });
                restSet = new Set(parseDates(hFm["休息日"]));
                workSet = new Set(parseDates(hFm["调休日"]));
            }

            const isRest = (dStr) => {
                if (restSet.has(dStr)) return true;
                if (workSet.has(dStr)) return false;
                const day = new Date(dStr).getDay();
                return day === 0 || day === 6;
            };

            const fileMap = new Map();
            const diaryFiles = this.fileCache.filter(f => f.path.includes(CONFIG.FOLDER));
            for (let i = 0; i < diaryFiles.length; i++) {
                const f = diaryFiles[i];
                const m = f.name.match(/\d{4}-\d{2}-\d{2}/);
                if (m) fileMap.set(m[0], f);
            }

            const mStartMoment = moment(String(monthStr), "YYYY-MM").startOf('month');
            const mEndMoment = mStartMoment.clone().endOf('month');
            const mS = mStartMoment.valueOf();
            const mE = mEndMoment.valueOf();
            
            const daysInMonth = mEndMoment.date();
            const mDays = [];
            const [y, mStrPart] = String(monthStr).split('-');
            for (let d = 1; d <= daysInMonth; d++) {
                const ds = `${y}-${mStrPart}-${String(d).padStart(2, '0')}`;
                mDays.push({ dStr: ds, isRest: isRest(ds) });
            }
            
            const totalDays = daysInMonth + CONFIG.READ_BACK_DAYS + CONFIG.READ_FORWARD_DAYS;
            const readRange = [];
            const dIter = new Date(mS);
            dIter.setDate(dIter.getDate() - CONFIG.READ_BACK_DAYS);

            for (let j = 0; j < totalDays; j++) {
                const yyyy = dIter.getFullYear();
                const mm = String(dIter.getMonth() + 1).padStart(2, '0');
                const dd = String(dIter.getDate()).padStart(2, '0');
                const ds = `${yyyy}-${mm}-${dd}`;
                
                const f = fileMap.get(ds);
                if (f) {
                    readRange.push(this.app.vault.cachedRead(f).then(c => ({
                        c, dStr: ds, f: f.basename
                    })));
                }
                dIter.setDate(dIter.getDate() + 1);
            }

            const docsResult = await Promise.allSettled(readRange);
            const docs = docsResult.filter(r => r.status === "fulfilled").map(r => r.value);

            const regex = /^(?:-\s+)?(\d{2}:\d{2}:\d{2})\s+(?:[^\s]+\s+)?(始|末)\s+(#\S+)(?:\s+(.*))?/;
            const evs = [];
            
            for (let d = 0; d < docs.length; d++) {
                const doc = docs[d];
                const baseTs = new Date(`${doc.dStr}T00:00:00`).getTime();
                const lines = doc.c.split('\n');
                for (let i = 0; i < lines.length; i++) {
                    const l = lines[i];
                    if (l.indexOf('#') === -1) continue; 
                    const m = l.match(regex);
                    if (m) {
                        const timeParts = m[1].split(':');
                        const ts = baseTs + Number(timeParts[0]) * 3600000 + Number(timeParts[1]) * 60000 + Number(timeParts[2]) * 1000;
                        evs.push({
                            ts: ts, type: m[2], tag: m[3], tagPrefix: m[3].split('/')[0],
                            note: (m[4] || "").trim(), file: doc.f, dStr: doc.dStr, lineText: l.trim() 
                        });
                    }
                }
            }
            evs.sort((a, b) => a.ts - b.ts);

            const categorySet = new Set(CONFIG.CATEGORIES);
            const rawTargetTags = (cache?.tags || []).map(t => t.tag).filter(t => !['#月记', '#日记'].includes(t));
            const normalizedTargets = new Set(rawTargetTags.flatMap(t => [t, t.split('/')[0]]));
            const getCat = (tagPrefix) => tagPrefix.replace('#', '');

            let allTasks = [];
            let activeMap = new Map();

            for (let i = 0; i < evs.length; i++) {
                const ev = evs[i];
                if (ev.type === "始") {
                    if (!activeMap.has(ev.tag)) activeMap.set(ev.tag, []);
                    activeMap.get(ev.tag).push({ 
                        start: ev.ts, note: ev.note, file: ev.file, dStr: ev.dStr,
                        tag: ev.tag, tagPrefix: ev.tagPrefix, lineText: ev.lineText
                    });
                } else if (ev.type === "末") {
                    const stack = activeMap.get(ev.tag);
                    if (stack && stack.length > 0) {
                        const active = stack.pop();
                        let finalNote = (ev.note && active.note && ev.note !== active.note) ? `${ev.note}→${active.note}` : (ev.note || active.note || "");
                        allTasks.push({ startTs: active.start, endTs: ev.ts, tag: ev.tag, cat: getCat(ev.tagPrefix), note: finalNote, file: active.file });
                    } else {
                        const vStart = new Date(`${ev.dStr}T00:00:00`).getTime();
                        allTasks.push({ startTs: vStart, endTs: ev.ts, tag: ev.tag, cat: getCat(ev.tagPrefix), note: ev.note, file: ev.file });
                    }
                }
            }
            
            const now = Date.now();
            for (const [tag, stack] of activeMap.entries()) {
                if (stack && stack.length > 0) {
                    const active = stack[stack.length - 1];
                    allTasks.push({ startTs: active.start, endTs: now, tag: active.tag, cat: getCat(active.tagPrefix), note: (active.note || "") + " (当前)", file: active.file });
                }
            }

            if (evs.length > 0) {
                const lastEv = evs[evs.length - 1];
                if (lastEv.type === "末" && now > lastEv.ts && now >= mS && now <= mE) {
                    allTasks.push({ startTs: lastEv.ts, endTs: now, tag: "#未记录", cat: "未记录", note: "空白", file: lastEv.file });
                }
            }

            const bigSleeps = allTasks.filter(t => t.cat === "睡觉" && (t.endTs - t.startTs) >= CONFIG.BIG_SLEEP_LIMIT * MS_MIN && new Date(t.endTs).getHours() <= 12);
            bigSleeps.sort((a, b) => a.startTs - b.startTs);
            const toDateStr = (ts) => moment(ts).format('YYYY-MM-DD');
            for (let i = 0; i < bigSleeps.length; i++) bigSleeps[i]._dStr = toDateStr(bigSleeps[i].endTs);

            let statsW = {}; let statsR = {};
            let combinedTagMinsW = 0; let combinedTagMinsR = 0;
            let dayCountW = 0; let dayCountR = 0;
            const sleepWindows = [];
            let sleepIdx = 0;

            for (let i = 0; i < mDays.length; i++) {
                const day = mDays[i];
                while (sleepIdx < bigSleeps.length && bigSleeps[sleepIdx]._dStr < day.dStr) sleepIdx++;
                const primarySleep = (sleepIdx < bigSleeps.length && bigSleeps[sleepIdx]._dStr === day.dStr) ? bigSleeps[sleepIdx] : null;
                if (!primarySleep) continue;

                if (day.isRest) dayCountR++; else dayCountW++;
                const windowStart = primarySleep.startTs;
                const windowEnd = (sleepIdx + 1 < bigSleeps.length) ? bigSleeps[sleepIdx + 1].startTs : Math.min(primarySleep.endTs + MS_DAY, mE);

                const dayStats = {};
                for (let c of categorySet) dayStats[c] = 0;
                sleepWindows.push({ dStr: day.dStr, start: windowStart, end: windowEnd, isRest: day.isRest, stats: dayStats });
            }

            allTasks.sort((a, b) => a.startTs - b.startTs);
            let w = 0;
            for (let i = 0; i < allTasks.length; i++) {
                const t = allTasks[i];
                const isCategory = categorySet.has(t.cat);
                const isTarget = normalizedTargets.has(t.tag);
                if (!isCategory && !isTarget) continue;

                while (w < sleepWindows.length && sleepWindows[w].end <= t.startTs) w++;
                let k = w;
                while (k < sleepWindows.length && sleepWindows[k].start < t.endTs) {
                    const win = sleepWindows[k];
                    const overlapS = Math.max(t.startTs, win.start);
                    const overlapE = Math.min(t.endTs, win.end);
                    const dur = (overlapE - overlapS) / MS_MIN;
                    if (dur > 0) {
                        if (isCategory) {
                            const pool = win.isRest ? statsR : statsW;
                            pool[t.cat] = (pool[t.cat] || 0) + dur;
                            win.stats[t.cat] += dur;
                        }
                        if (isTarget) {
                            if (win.isRest) combinedTagMinsR += dur;
                            else combinedTagMinsW += dur;
                        }
                    }
                    k++;
                }
            }

            const avgsW = {}; const avgsR = {};
            for (let c of Array.from(categorySet)) {
                avgsW[c] = (statsW[c] || 0) / (dayCountW || 1);
                avgsR[c] = (statsR[c] || 0) / (dayCountR || 1);
            }
            const combinedTagAvg = { W: combinedTagMinsW / (dayCountW || 1), R: combinedTagMinsR / (dayCountR || 1), names: rawTargetTags.join(", ") };
            
            const displayTasks = [];
            for (let i = 0; i < allTasks.length; i++) {
                const t = allTasks[i];
                if (t.endTs > mS && t.startTs < mE) {
                    const tagParts = t.tag.replace('#', '').split('/');
                    const subCat = tagParts.length > 1 ? tagParts[1] : tagParts[0];
                    let finalDisplayText = subCat;
                    if (t.note && t.note !== t.tag.replace('#', '')) finalDisplayText = `${subCat}|${t.note}`;

                    displayTasks.push({
                        start: moment(t.startTs), end: moment(t.endTs), cat: t.cat, 
                        icon: CONFIG.ICONS[t.cat] || "❓", color: CONFIG.COLORS[t.cat] || "#888",
                        note: finalDisplayText, file: t.file, rawTag: t.tag
                    });
                }
            }
            const dailyStats = {};
            for (let i = 0; i < sleepWindows.length; i++) dailyStats[sleepWindows[i].dStr] = sleepWindows[i].stats;

            const res = { mTitle: mStartMoment.format("YYYY年 MM月"), startM: mStartMoment, endM: mEndMoment, tasks: displayTasks, avgsW, avgsR, combinedTagAvg, dailyStats, mDays, config: CONFIG };

            // 渲染 UI
            const esc = (s) => (s || "").toString().replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]));
            const MIN_PER_DAY = 1440;
            const SCALE = 100 / MIN_PER_DAY;
            const PX_OFFSET_PCT = 100 / MIN_PER_DAY;

            const showIdealZones = String(frontmatter['睡醒']).toLowerCase() === "true";
            const showFocusZones = String(frontmatter['专注']).toLowerCase() === "true";
            const showRealityLine = String(frontmatter['红线']).toLowerCase() === "true";
            const showNumberPoint = String(frontmatter['数字']).toLowerCase() === "true";
            const shouldMerge = String(frontmatter['合并']).toLowerCase() === "true";
            const isHighlightMode = rawTargetTags.length > 0;
            const pageTagSet = new Set(rawTargetTags);

            if (!document.getElementById('mb-custom-style-override')) {
                const style = document.createElement('style');
                style.id = 'mb-custom-style-override';
                style.innerHTML = '.mb-wrapper .mb-task-block::after, .mb-wrapper .mb-task-block::before { display: none !important; content: none !important; }';
                document.head.appendChild(style);
            }

            let tt = document.getElementById('mb-custom-tooltip');
            if (!tt) {
                tt = document.createElement('div');
                tt.id = 'mb-custom-tooltip';
                tt.style.cssText = 'position:fixed; z-index:9999; background:var(--background-secondary); border:1px solid var(--background-modifier-border); padding:6px 10px; border-radius:4px; display:none; pointer-events:none; white-space:pre-wrap; word-break:break-all; font-size:13px; color:var(--text-normal); box-shadow:0 4px 10px rgba(0,0,0,0.15);';
                document.body.appendChild(tt);
            }

            el.addEventListener('click', (e) => {
                const b = e.target.closest('.mb-task-block');
                if (b) this.app.workspace.openLinkText(b.getAttribute('data-link'), '', false);
            });
            el.addEventListener('mouseover', (e) => {
                const b = e.target.closest('.mb-task-block');
                if (b && b.hasAttribute('data-hover-tip')) {
                    tt.textContent = b.getAttribute('data-hover-tip');
                    tt.style.display = 'block';
                }
            });
            el.addEventListener('mousemove', (e) => {
                if (tt.style.display === 'block') {
                    let x = e.clientX + 15; let y = e.clientY - 10; 
                    const rect = tt.getBoundingClientRect();
                    if (x + rect.width > window.innerWidth) x = e.clientX - rect.width - 15;
                    if (y + rect.height > window.innerHeight) y = window.innerHeight - rect.height - 10;
                    tt.style.left = x + 'px'; tt.style.top = y + 'px';
                }
            });
            el.addEventListener('mouseout', (e) => {
                if (e.target.closest('.mb-task-block')) tt.style.display = 'none';
            });

            const fmt = (mins) => Math.max(0, mins / 60).toFixed(1).padStart(4, '0');
            const allColors = [...CONFIG.CATEGORIES, "未记录"];
            const varStyles = allColors.map(c => `--c-${c}: ${CONFIG.COLORS[c]};`).join(' ');

            const wrap = el.createEl('div', { cls: 'mb-wrapper' });
            wrap.setAttribute('style', varStyles);

            const todayStr = moment().format('YYYY-MM-DD');
            const yestStr = moment().subtract(1, 'days').format('YYYY-MM-DD');
            const dStatsToday = res.dailyStats[todayStr] || {};
            const dStatsYest = res.dailyStats[yestStr] || {};

            let combinedHtml = "";
            if (res.combinedTagAvg && (res.combinedTagAvg.W > 0 || res.combinedTagAvg.R > 0)) {
                combinedHtml = `<div class="mb-stat-item" style="color: var(--text-muted);" title="合并统计: ${esc(res.combinedTagAvg.names)}"><span class="mb-stat-icon">🏷️</span><div class="mb-stat-v"><span style="opacity: 0;">昨 00.0</span><span>工 ${fmt(res.combinedTagAvg.W)}</span><span>休 ${fmt(res.combinedTagAvg.R)}</span><span style="opacity: 0;">今 00.0</span></div></div>`;
            }

            const catStatsArr = res.config.CATEGORIES.map(cat => `<div class="mb-stat-item" style="color: var(--c-${cat});"><span class="mb-stat-icon">${res.config.ICONS[cat]}</span><div class="mb-stat-v"><span>昨 ${fmt(dStatsYest[cat] || 0)}</span><span>工 ${fmt(res.avgsW[cat])}</span><span>休 ${fmt(res.avgsR[cat])}</span><span>今 ${fmt(dStatsToday[cat] || 0)}</span></div></div>`);
            const statsHtml = `<div class="mb-stats-bar" style="user-select: text;">${catStatsArr.join('')}${combinedHtml}</div>`;

            const dailyMap = Object.create(null);
            const startLimitTs = res.startM.valueOf();
            const endLimitTs = res.endM.clone().endOf('day').valueOf();

            for (let tIdx = 0; tIdx < res.tasks.length; tIdx++) {
                const t = res.tasks[tIdx];
                const startStr = t.start.format("HH:mm");
                let cleanNote = (t.note || "").replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, '$1');
                const fileEsc = esc(t.file); 
                let hl = false;
                if (isHighlightMode && t.rawTag) {
                    const prefix = t.rawTag.split('/')[0];
                    hl = pageTagSet.has(t.rawTag) || pageTagSet.has(prefix);
                }
                const hlClass = isHighlightMode ? (hl ? " hl-focus" : " hl-dim") : "";
                const taskStartTs = Math.max(t.start.valueOf(), startLimitTs);
                const taskEndTs = Math.min(t.end.valueOf(), endLimitTs);
                if (taskStartTs >= taskEndTs) continue;

                const startD = new Date(taskStartTs);
                const endDayTs = new Date(new Date(taskEndTs).getFullYear(), new Date(taskEndTs).getMonth(), new Date(taskEndTs).getDate()).getTime();
                let currentDayStartTs = new Date(startD.getFullYear(), startD.getMonth(), startD.getDate()).getTime();

                while (currentDayStartTs <= endDayTs) {
                    const dayEndTs = currentDayStartTs + 86400000 - 1;
                    const segStartTs = Math.max(taskStartTs, currentDayStartTs);
                    const segEndTs = Math.min(taskEndTs, dayEndTs);
                    if (segStartTs < segEndTs) {
                        const dObj = new Date(currentDayStartTs);
                        const dKey = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}-${String(dObj.getDate()).padStart(2, '0')}`;
                        if (!dailyMap[dKey]) dailyMap[dKey] = [];
                        const topMins = new Date(segStartTs).getHours() * 60 + new Date(segStartTs).getMinutes();
                        const heightMins = (segEndTs - segStartTs) / 60000;
                        dailyMap[dKey].push({
                            fileEsc, cat: t.cat, hlClass, topPct: topMins * SCALE, heightPct: heightMins * SCALE, totalMins: heightMins, lineTip: `${startStr} ${t.icon ? `${t.icon} ` : ""}${(heightMins / 60).toFixed(1)}|${cleanNote}`
                        });
                    }
                    currentDayStartTs += 86400000;
                }
            }

            const dayColsHtmlArr = []; const xAxisHtmlArr = [];
            for (let idx = 0; idx < res.mDays.length; idx++) {
                const d = res.mDays[idx];
                const align = (idx < 5) ? "tip-left" : (idx > res.mDays.length - 6 ? "tip-right" : "tip-center");
                let blocksData = dailyMap[d.dStr] || [];
                
                if (shouldMerge && blocksData.length > 0) {
                    blocksData.sort((a, b) => a.topPct - b.topPct);
                    const merged = []; let current = Object.assign({}, blocksData[0]);
                    current.mergedTips = [current.lineTip];
                    for (let j = 1; j < blocksData.length; j++) {
                        const next = blocksData[j];
                        if (current.cat === next.cat && (current.topPct + current.heightPct) >= (next.topPct - 0.5)) {
                            current.heightPct = Math.max(current.topPct + current.heightPct, next.topPct + next.heightPct) - current.topPct;
                            current.totalMins += next.totalMins;
                            current.mergedTips.push(next.lineTip); current.isMerged = true;
                        } else {
                            merged.push(current); current = Object.assign({}, next); current.mergedTips = [current.lineTip];
                        }
                    }
                    merged.push(current); blocksData = merged;
                } else {
                    for (let j = 0; j < blocksData.length; j++) blocksData[j].mergedTips = [blocksData[j].lineTip];
                }

                const blocksArr = blocksData.map(b => {
                    let wrappedLines = b.mergedTips.map(line => line.length > 56 ? line.replace(/(.{56})/g, '$1\n').replace(/\n$/, '') : line);
                    if (b.isMerged) wrappedLines.push(`[总计: ${(b.totalMins / 60).toFixed(1)}]`);
                    return `<div class="mb-task-block ${align} cat-${b.cat}${b.hlClass}" data-link="${b.fileEsc}" data-hover-tip="${esc(wrappedLines.join('\n'))}" style="top:${b.topPct}%; height:${b.heightPct + PX_OFFSET_PCT}%;"></div>`;
                });
                
                const ds = res.dailyStats[d.dStr];
                let tipArr = [`${d.dStr}`];
                if (ds) res.config.CATEGORIES.forEach(cat => tipArr.push(`${res.config.ICONS[cat] || ''} ${fmt(ds[cat] || 0)}`));

                dayColsHtmlArr.push(`<div class="mb-day-col">${blocksArr.join('')}</div>`);
                xAxisHtmlArr.push(`<div class="mb-x-label" style="border-bottom: 5px solid ${d.isRest ? "#16c60c" : "#d92647"};" aria-label="${esc(tipArr.join('\n'))}" data-tooltip-position="top"><span class="mb-x-text">${d.dStr.slice(5)}</span></div>`);
            }

            let refLinesHtml = '';
            if (showIdealZones) refLinesHtml = [5 * 60 + 30, 13 * 60, 13 * 60 + 30, 21 * 60 + 30].map(line => `<div class="mb-ref-line" style="top: ${line * SCALE}%;"></div>`).join('');

            let focusBandsHtml = '';
            if (showFocusZones) focusBandsHtml = [{s:360,e:450}, {s:480,e:570}, {s:600,e:690}, {s:840,e:930}, {s:960,e:1050}, {s:1140,e:1230}].map(b => `<div class="mb-focus-band" style="top: ${b.s * SCALE}%; height: ${(b.e - b.s) * SCALE}%;"></div>`).join('');
            
            let currentTimeHtml = ''; let nextFocusHtml = '';
            const todayIdx = res.mDays.findIndex(d => d.dStr === todayStr);

            if (todayIdx !== -1) {
                let nowH = new Date().getHours(); let nowM = new Date().getMinutes();
                const testTime = frontmatter['测试时间'];
                if (testTime) {
                    const timeMatch = String(testTime).match(/(\d{1,2}):(\d{2})/);
                    if (timeMatch) { nowH = parseInt(timeMatch[1], 10); nowM = parseInt(timeMatch[2], 10); }
                }

                const nowMins = nowH * 60 + nowM;
                const currentTopPct = nowMins * SCALE;
                const isNearEnd = todayIdx >= res.mDays.length - 3;
                const hPosStyle = isNearEnd ? `right: ${((res.mDays.length - 1 - todayIdx) / res.mDays.length) * 100}%;` : `left: ${(todayIdx + 1) / res.mDays.length * 100}%;`;
                const alignClass = isNearEnd ? 'mb-align-right' : 'mb-align-left';

                let nfLabelHtml = ''; let ctLabelHtml = '';
                if (showNumberPoint) {
                    const nextFocus = [{s:360}, {s:480}, {s:600}, {s:840}, {s:960}, {s:1140}].find(b => b.s >= nowMins);
                    if (nextFocus && !((nowMins < 13 * 60) && (nextFocus.s >= 13 * 60))) {
                        nextFocusHtml = `<div class="mb-next-focus-line" style="top: ${nextFocus.s * SCALE}%;"></div>`;
                        nfLabelHtml = `<div class="mb-nf-label ${alignClass}">${String(Math.floor(nextFocus.s / 60)).padStart(2, '0')}:${String(nextFocus.s % 60).padStart(2, '0')}</div>`;
                    }
                    ctLabelHtml = `<div class="mb-ct-label ${alignClass}">${String(nowH).padStart(2, '0')}:${String(nowM).padStart(2, '0')}</div>`;
                }

                let timeLineHtml = showRealityLine ? `<div class="mb-current-time-line" style="top: ${currentTopPct}%;"></div>` : '';
                currentTimeHtml = `${timeLineHtml}${(ctLabelHtml || nfLabelHtml) ? `<div class="mb-current-time-anchor" style="top: ${currentTopPct}%; ${hPosStyle}">${ctLabelHtml}${nfLabelHtml}</div>` : ''}`;
            }

            wrap.innerHTML = `<div class="mb-title-row"><div class="mb-title">${res.mTitle}</div></div>${statsHtml}<div class="mb-graph-area"><div class="mb-days-area">${focusBandsHtml}${refLinesHtml}${nextFocusHtml}${currentTimeHtml}${dayColsHtmlArr.join('')}</div></div><div class="mb-x-axis">${xAxisHtmlArr.join('')}</div>`;
        });
    }

    onunload() {
        this.fileCache = [];
    }
}