// @ts-nocheck
import * as obsidian from "obsidian";
import { assembleFile, inspectFrontmatter } from "@sync/shared";
import { FILE_PREFIX_RE, SHORT_FILE_PREFIX_RE } from "./knowledgeContract.js";
import { isProtectedDocumentPath as isProtectedKnowledgePath, isUntitledDraft } from "./vaultStructure.js";
import type { FeishuSyncPlugin } from "./main.js";

export function registerWritingStudio(plugin: FeishuSyncPlugin): void {
  const { app } = plugin;
  const syncActionStates = () => {
    document.querySelectorAll("[data-kf-action='yaml']").forEach((el) => el.classList.toggle("is-active", document.body.classList.contains("fstb-show-all-yaml")));
    document.querySelectorAll("[data-kf-action='focus']").forEach((el) => el.classList.toggle("is-active", document.body.classList.contains("metion-focus-mode")));
    document.querySelectorAll("[data-kf-action='typewriter']").forEach((el) => el.classList.toggle("is-active", typewriterEnabled));
    document.querySelectorAll("[data-kf-action='poem']").forEach((el) => el.classList.toggle("is-active", alignMode !== "left" || document.body.classList.contains("metion-indent-2em")));
    document.querySelectorAll("[data-kf-action='zen']").forEach((el) => el.classList.toggle("is-active", document.body.classList.contains("metion-zen-mode")));
  };
  // 多套机械打字机音效引擎：Nocturne 清脆合成 / 温润低噪 / CHANG KONG 310 实录原音（均搭配实录金属回车铃）
  let twAudioCtx = null;
  let twBuffers = null;
  let twInitPromise = null;
  let twSoundProfile = localStorage.getItem("kf_tw_sound_profile") || "nocturne";
  let twSoundEnabled = localStorage.getItem("kf_tw_sound_on") !== "0";
  let twVolume = Number(localStorage.getItem("kf_tw_volume") || "0.45");
  let twCenterEnabled = localStorage.getItem("kf_tw_center_on") !== "0";
  let twAnimEnabled = localStorage.getItem("kf_tw_anim_on") !== "0";
  const initTypewriterBuffers = async () => {
    if (twBuffers) return twBuffers;
    if (twInitPromise) return twInitPromise;
    twInitPromise = (async () => {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!Ctx || !Offline) return null;
      if (!twAudioCtx) twAudioCtx = new Ctx();
      const VOICES = {
        nocturne: { body: 190, bodyGain: 0.55, click: 3500, clickGain: 0.92, ring: 4200, ringGain: 0.22, level: 0.9 },
        soft: { body: 150, bodyGain: 0.65, click: 2200, clickGain: 0.45, ring: 2800, ringGain: 0.08, level: 0.78 }
      };
      const SR = 44100;
      const DUR = { key: 0.18, space: 0.22, backspace: 0.16, return: 0.62, bell: 1.4, tab: 0.3 };
      const randGen = (seed) => {
        let s = seed >>> 0;
        return () => {
          s = (s + 0x6d2b79f5) >>> 0;
          let t = s;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      };
      const mkEnv = (ctx, at, peak, decay, attack = 0.0006) => {
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(peak, at + attack);
        g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
        return g;
      };
      const mkBurst = (ctx, out, rand, type, freq, q, at, peak, decay) => {
        const len = Math.max(1, Math.ceil((decay + 0.02) * ctx.sampleRate));
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = rand() * 2 - 1;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const biq = ctx.createBiquadFilter();
        biq.type = type;
        biq.frequency.value = freq;
        if (q) biq.Q.value = q;
        src.connect(biq).connect(mkEnv(ctx, at, peak, decay)).connect(out);
        src.start(at);
      };
      const mkThump = (ctx, out, freq, at, peak, decay) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq * 1.6, at);
        osc.frequency.exponentialRampToValueAtTime(freq, at + 0.02);
        osc.connect(mkEnv(ctx, at, peak, decay)).connect(out);
        osc.start(at);
        osc.stop(at + decay + 0.05);
      };
      const mkStrike = (ctx, out, v, rand, weight) => {
        const j = () => 0.92 + rand() * 0.16;
        mkBurst(ctx, out, rand, "highpass", v.click * j(), 0.7, 0, v.clickGain, 0.012);
        mkThump(ctx, out, v.body * j() * (2 - weight), 0, v.bodyGain * weight, 0.05);
        if (v.ringGain > 0) mkBurst(ctx, out, rand, "bandpass", v.ring * j(), 16, 0.002, v.ringGain, 0.1);
        mkBurst(ctx, out, rand, "bandpass", v.click * 0.7 * j(), 2, 0.024 + rand() * 0.008, v.clickGain * 0.28, 0.01);
      };
      const renderOne = async (voice, kind, seed) => {
        const ctx = new Offline(1, Math.ceil(DUR[kind] * SR), SR);
        const rand = randGen(seed);
        const out = ctx.createGain();
        out.gain.value = voice.level;
        out.connect(ctx.destination);
        if (kind === "key") {
          mkStrike(ctx, out, voice, rand, 1);
        } else if (kind === "space") {
          mkStrike(ctx, out, { ...voice, clickGain: voice.clickGain * 0.5, ringGain: 0 }, rand, 1.25);
        } else if (kind === "backspace") {
          mkStrike(ctx, out, { ...voice, bodyGain: voice.bodyGain * 0.5 }, rand, 0.7);
        } else if (kind === "tab") {
          mkThump(ctx, out, voice.body * 0.9, 0, voice.bodyGain * 0.6, 0.04);
          for (let i = 0; i < 6; i++) mkBurst(ctx, out, rand, "bandpass", 2900 + rand() * 300, 4, 0.03 + i * 0.013, 0.2, 0.006);
          mkThump(ctx, out, voice.body * 0.75, 0.12, voice.bodyGain * 0.8, 0.06);
        } else if (kind === "return") {
          for (let i = 0; i < 5; i++) mkBurst(ctx, out, rand, "bandpass", 2200 + rand() * 400, 3, i * 0.026, 0.45 - i * 0.06, 0.008);
          mkThump(ctx, out, voice.body * 0.7, 0.28, voice.bodyGain * 1.1, 0.08);
          mkBurst(ctx, out, rand, "highpass", 1500, 0.7, 0.28, 0.5, 0.02);
        } else if (kind === "bell") {
          for (const [f, pk, dc] of [[2093, 0.35, 1.1], [5230, 0.09, 0.5], [3150, 0.07, 0.8]]) {
            const o = ctx.createOscillator();
            o.frequency.value = f;
            o.connect(mkEnv(ctx, 0, pk, dc, 0.002)).connect(out);
            o.start(0);
            o.stop(dc + 0.1);
          }
        }
        return ctx.startRendering();
      };
      const buildVoiceMap = async (voice) => {
        const m = {};
        for (const kind of Object.keys(DUR)) {
          const count = kind === "bell" ? 1 : 4;
          m[kind] = [];
          for (let i = 0; i < count; i++) m[kind].push(await renderOne(voice, kind, (i + 1) * 7919 + kind.length * 97));
        }
        return m;
      };
      const nocturneMap = await buildVoiceMap(VOICES.nocturne);
      const softMap = await buildVoiceMap(VOICES.soft);
      const changkongMap = { ...nocturneMap };
      try {
        const loadSample = async (file) => {
          const rel = `${app.vault.configDir}/plugins/knowflow/zen-assets/typewriter/${file}`;
          if (!(await app.vault.adapter.exists(rel))) return null;
          const url = app.vault.adapter.getResourcePath(rel);
          const res = await fetch(url);
          if (!res.ok) return null;
          const ab = await res.arrayBuffer();
          return await twAudioCtx.decodeAudioData(ab);
        };
        const realBell = await loadSample("bell.wav");
        if (realBell) {
          nocturneMap.bell = [realBell];
          softMap.bell = [realBell];
          changkongMap.bell = [realBell];
        }
        const realKeys = (await Promise.all(["key-1.wav", "key-2.wav", "key-3.wav", "key-4.wav"].map(loadSample))).filter(Boolean);
        if (realKeys.length) changkongMap.key = realKeys;
        const realSpace = await loadSample("space.wav");
        if (realSpace) changkongMap.space = [realSpace];
        const realBackspace = await loadSample("backspace.wav");
        if (realBackspace) changkongMap.backspace = [realBackspace];
      } catch {
      }
      twBuffers = { nocturne: nocturneMap, soft: softMap, changkong: changkongMap };
      return twBuffers;
    })();
    return twInitPromise;
  };
  const playTypewriterSound = (key = "", forcePlay = false) => {
    if (!twSoundEnabled && !forcePlay) return;
    void (async () => {
      try {
        const all = await initTypewriterBuffers();
        if (!all || !twAudioCtx) return;
        if (twAudioCtx.state === "suspended") await twAudioCtx.resume();
        const bufs = all[twSoundProfile] || all.nocturne;
        const kind = key === "Enter" ? "return" : (key === "Backspace" || key === "Delete") ? "backspace" : key === " " ? "space" : key === "Tab" ? "tab" : "key";
        const list = bufs[kind] || bufs.key;
        const gain = twAudioCtx.createGain();
        gain.gain.value = Math.max(0.05, Math.min(1.6, twVolume));
        gain.connect(twAudioCtx.destination);
        const src = twAudioCtx.createBufferSource();
        src.buffer = list[Math.floor(Math.random() * list.length)];
        src.connect(gain);
        src.start();
        if (key === "Enter" && bufs.bell?.[0]) {
          const b = twAudioCtx.createBufferSource();
          b.buffer = bufs.bell[0];
          b.connect(gain);
          b.start(twAudioCtx.currentTime + 0.03);
        }
      } catch {
      }
    })();
  };
  const ZEN_BACKGROUNDS = [
    "unsplash-Samuel Scalzo.jpg",
    "the_three.jpg",
    "oriento-cmWUcVSJWOw-unsplash.jpg",
    "yue-su-9oR0KiSHgVc-unsplash.jpg",
    "vital-sinkevich-e12q92hf9Xg-unsplash.jpg",
    "jeremy-cai-B8UTPKlHNyw-unsplash.jpg",
    "asoggetti-zxcBR3zNc7I-unsplash.jpg",
    "mak-wrWMAmnzwMM-unsplash.jpg",
    "godslar-zboO0K1WfY4-unsplash.jpg",
    "david-pena-oXfI6DWy0Lk-unsplash.jpg",
    "michal-zych-qV8VSz-zgkE-unsplash.jpg",
    "1514912837785-f1c25c6d4281.jpg",
    "the-handsome.jpg",
    "unsplash-Nikhil kumar.jpg",
    "unsplash-Ellen Qin.jpg",
    "unsplash-CHUTTERSNAP.jpg",
    "unsplash-Erwan Hesry.jpg",
    "unsplash-Rita Chou.jpg",
    "unsplash-Gradienta.jpg",
    "unsplash-Guillaume Archambault.jpg",
    "unsplash-Masaaki Komori.jpg",
    "unsplash-Hugo Kerr.jpg",
    "unsplash-Valery Rabchenyuk.jpg",
    "unsplash-Ketan Krishnan.jpg"
  ];
  const ZEN_SOUNDS = [
    { file: "rain.mp3", label: "\u843D\u96E8" },
    { file: "summer_night.mp3", label: "\u590F\u591C" },
    { file: "sea_and_wind.mp3", label: "\u6D77\u98CE" },
    { file: "sea_and_bird.mp3", label: "\u6D77\u9E25" },
    { file: "morning_bird.mp3", label: "\u6668\u9E1F" },
    { file: "summer_cicada.mp3", label: "\u8749\u9E23" },
    { file: "morning_city.mp3", label: "\u6668\u57CE" },
    { file: "mixed_nature.mp3", label: "\u81EA\u7136" }
  ];
  let zenBgIdx = Number(localStorage.getItem("kf_zen_bg_idx") || "0") % ZEN_BACKGROUNDS.length;
  let zenSoundIdx = Number(localStorage.getItem("kf_zen_sound_idx") || "0") % ZEN_SOUNDS.length;
  let zenSoundOn = false;
  let zenAudioEl = null;
  const applyZenBackground = () => {
    const bgName = ZEN_BACKGROUNDS[zenBgIdx];
    const rel = `${app.vault.configDir}/plugins/knowflow/zen-assets/backgrounds/${bgName}`;
    const url = app.vault.adapter.getResourcePath(rel);
    document.documentElement.style.setProperty("--kf-zen-bg", `url("${url}")`);
  };
  const syncZenAudio = () => {
    if (!zenSoundOn || !document.body.classList.contains("metion-zen-mode")) {
      if (zenAudioEl) zenAudioEl.pause();
      return;
    }
    const snd = ZEN_SOUNDS[zenSoundIdx];
    const rel = `${app.vault.configDir}/plugins/knowflow/zen-assets/musics/${snd.file}`;
    const url = app.vault.adapter.getResourcePath(rel);
    if (!zenAudioEl) {
      zenAudioEl = new Audio();
      zenAudioEl.loop = true;
      zenAudioEl.volume = 0.45;
    }
    if (zenAudioEl.src !== url) zenAudioEl.src = url;
    void zenAudioEl.play().catch(() => {
    });
  };
  const ensureZenDock = () => {
    if (document.getElementById("kf-zen-dock")) return;
    const dock = document.createElement("div");
    dock.id = "kf-zen-dock";
    const menu = document.createElement("div");
    menu.id = "kf-zen-menu";
    const trigger = document.createElement("button");
    trigger.id = "kf-zen-trigger";
    trigger.type = "button";
    trigger.setAttribute("aria-label", "\u7985\u6A21\u5F0F\u8BBE\u7F6E");
    obsidian.setIcon(trigger, "moon");
    const renderMenu = () => {
      menu.innerHTML = "";
      const addRow = (left, right, onClick) => {
        const row = document.createElement("div");
        row.className = "kf-zen-row";
        row.innerHTML = `<span>${left}</span><span class="kf-zen-muted">${right}</span>`;
        row.addEventListener("click", (e) => {
          e.stopPropagation();
          onClick();
          renderMenu();
        });
        menu.appendChild(row);
      };
      addRow("\u80CC\u666F\u56FE\u50CF\uFF08\u5207\u6362\uFF09", `${zenBgIdx + 1}/${ZEN_BACKGROUNDS.length}`, () => {
        zenBgIdx = (zenBgIdx + 1) % ZEN_BACKGROUNDS.length;
        localStorage.setItem("kf_zen_bg_idx", String(zenBgIdx));
        applyZenBackground();
      });
      addRow("\u5F00\u5173\u201C\u80CC\u666F\u97F3\u201D", zenSoundOn ? "\u5DF2\u5F00" : "\u5DF2\u5173", () => {
        zenSoundOn = !zenSoundOn;
        syncZenAudio();
      });
      addRow("\u80CC\u666F\u97F3\uFF08\u5207\u6362\uFF09", ZEN_SOUNDS[zenSoundIdx].label, () => {
        zenSoundIdx = (zenSoundIdx + 1) % ZEN_SOUNDS.length;
        localStorage.setItem("kf_zen_sound_idx", String(zenSoundIdx));
        zenSoundOn = true;
        syncZenAudio();
      });
      addRow("打字机音效（简易模式）", twSoundEnabled ? "已开" : "已关", () => {
        twSoundEnabled = !twSoundEnabled;
        localStorage.setItem("kf_tw_sound_on", twSoundEnabled ? "1" : "0");
        if (twSoundEnabled) playTypewriterSound("a", true);
      });
      addRow("打字机音色（切换）", twSoundProfile === "nocturne" ? "Nocturne" : twSoundProfile === "soft" ? "温润低噪" : "Chang Kong", () => {
        const profiles = ["nocturne", "soft", "changkong"];
        const idx = profiles.indexOf(twSoundProfile);
        twSoundProfile = profiles[(idx + 1) % profiles.length];
        localStorage.setItem("kf_tw_sound_profile", twSoundProfile);
        twSoundEnabled = true;
        localStorage.setItem("kf_tw_sound_on", "1");
        playTypewriterSound("a", true);
      });
      addRow("\u9000\u51FA\u7985\u6A21\u5F0F", "\u238B", () => {
        menu.classList.remove("open");
        toggleZen();
      });
    };
    trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      renderMenu();
      menu.classList.toggle("open");
    });
    document.addEventListener("click", () => menu.classList.remove("open"));
    dock.appendChild(menu);
    dock.appendChild(trigger);
    document.body.appendChild(dock);
  };
  const toggleYaml = () => {
    const showing = document.body.classList.toggle("fstb-show-all-yaml");
    syncActionStates();
    new obsidian.Notice(showing ? "\u{1F441}\uFE0F \u5DF2\u4E34\u65F6\u663E\u793A YAML \u5C5E\u6027\u680F" : "\u{1F648} \u5DF2\u9690\u85CF YAML \u5C5E\u6027\u680F");
  };
  class KnowFlowRenameModal extends obsidian.Modal {
    constructor(app2, initialTitle, prefix, onSubmit) {
      super(app2);
      this.initialTitle = initialTitle;
      this.prefix = prefix;
      this.onSubmit = onSubmit;
    }
    onOpen() {
      const { contentEl } = this;
      contentEl.empty();
      contentEl.createEl("h3", { text: "\u270D\uFE0F \u79D1\u5B66\u91CD\u547D\u540D\uFF08\u540C\u6B65\u6587\u4EF6\u540D + YAML + \u6B63\u6587\u6807\u9898\uFF09" });
      if (this.prefix) {
        contentEl.createEl("p", {
          text: `\u5C06\u81EA\u52A8\u4FDD\u7559\u7F16\u7801\u524D\u7F00\uFF1A${this.prefix}`,
          cls: "setting-item-description"
        });
      }
      const input = contentEl.createEl("input", { type: "text", value: this.initialTitle });
      input.style.width = "100%";
      input.style.margin = "10px 0 14px";
      input.focus();
      input.select();
      const submit = async () => {
        const val = input.value.replace(/[\\/:*?"<>|]/g, "").trim();
        if (!val) {
          new obsidian.Notice("\u26A0\uFE0F \u6807\u9898\u4E0D\u80FD\u4E3A\u7A7A");
          return;
        }
        this.close();
        await this.onSubmit(val);
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void submit();
        }
      });
      const row = contentEl.createDiv({ cls: "modal-button-container" });
      const okBtn = row.createEl("button", { text: "\u786E\u8BA4\u91CD\u547D\u540D", cls: "mod-cta" });
      okBtn.addEventListener("click", () => { void submit(); });
      const cancelBtn = row.createEl("button", { text: "\u53D6\u6D88" });
      cancelBtn.addEventListener("click", () => this.close());
    }
  }
  const applyScientificRename = async (file, prefix, newCleanTitle) => {
    const dir = file.parent?.path ?? "";
    let targetPath = dir ? `${dir}/${prefix}${newCleanTitle}.md` : `${prefix}${newCleanTitle}.md`;
    let bump = 2;
    while (targetPath !== file.path && (await app.vault.adapter.exists(targetPath))) {
      targetPath = dir ? `${dir}/${prefix}${newCleanTitle} (${bump}).md` : `${prefix}${newCleanTitle} (${bump}).md`;
      bump += 1;
    }
    if (targetPath !== file.path) {
      if (app.fileManager?.renameFile) {
        await app.fileManager.renameFile(file, targetPath);
      } else {
        await app.vault.rename(file, targetPath);
      }
    }
    const renamedFile = app.vault.getAbstractFileByPath(targetPath) ?? file;
    if (renamedFile && renamedFile.extension === "md") {
      try {
        const content = await app.vault.read(renamedFile);
        const inspected = inspectFrontmatter(content);
        if (inspected.status === "valid" && inspected.frontmatter) {
          const fm = { ...inspected.frontmatter };
          let body = inspected.body;
          fm.title = newCleanTitle;
          fm.\u8F93\u5165 = targetPath.replace(/\.md$/i, "");
          if (Object.prototype.hasOwnProperty.call(fm, "\u6765\u6E90")) {
            fm.\u6765\u6E90 = renamedFile.parent?.path ?? "";
          }
          const h1Match = body.match(/^(\s*#\s+)([^\r\n]+)(\r?\n|$)/);
          if (h1Match) {
            body = `${h1Match[1]}${newCleanTitle}${h1Match[3]}${body.slice(h1Match[0].length)}`;
          } else {
            body = `\n# ${newCleanTitle}\n${body.startsWith("\n") ? body.slice(1) : body}`;
          }
          const newContent = assembleFile(fm, body, { hasBom: inspected.hasBom, lineEnding: inspected.lineEnding });
          plugin.automaticRecognitionIgnore?.set?.(targetPath, Date.now() + 5e3);
          await app.vault.modify(renamedFile, newContent);
        }
      } catch {
      }
    }
    new obsidian.Notice(`\u270D\uFE0F \u5DF2\u5B8C\u6210\u79D1\u5B66\u91CD\u547D\u540D\uFF1A${prefix}${newCleanTitle}`);
  };
  const renameFromFirstLineNow = async () => {
    const activeView = app.workspace.getActiveViewOfType?.(obsidian.MarkdownView);
    const file = activeView?.file ?? app.workspace.getActiveFile?.();
    if (!file || file.extension !== "md") {
      new obsidian.Notice("\u26A0\uFE0F \u8BF7\u5148\u6253\u5F00\u4E00\u7BC7 Markdown \u7B14\u8BB0");
      return;
    }
    if (isProtectedKnowledgePath(file.path)) {
      new obsidian.Notice("\u26A0\uFE0F \u53D7\u4FDD\u62A4\u76EE\u5F55\u4E0D\u5141\u8BB8\u6B64\u91CD\u547D\u540D");
      return;
    }
    const isUntitled = isUntitledDraft(file.basename);
    if (isUntitled) {
      let raw = activeView?.editor?.getValue?.();
      if (typeof raw !== "string") raw = await app.vault.read(file);
      let body = raw;
      if (body.startsWith("---")) {
        const end = body.indexOf("\n---", 3);
        if (end !== -1) body = body.slice(end + 4);
      }
      const firstLine = body.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) || "";
      const cleanTitle = firstLine.replace(/^#+\s*/, "").replace(/[\\/:*?"<>|]/g, "").trim();
      if (cleanTitle.length >= 1 && cleanTitle.length <= 12 && !/^>\s*\[!|^---+$|^https?:\/\//i.test(firstLine) && !isUntitledDraft(cleanTitle)) {
        await applyScientificRename(file, "", cleanTitle);
        return;
      }
      new KnowFlowRenameModal(app, "", "", (val) => applyScientificRename(file, "", val)).open();
      return;
    }
    const prefixMatch = file.basename.match(SHORT_FILE_PREFIX_RE) || file.basename.match(FILE_PREFIX_RE);
    const prefix = prefixMatch ? prefixMatch[0] : "";
    const curClean = file.basename.slice(prefix.length).trim() || file.basename;
    new KnowFlowRenameModal(app, curClean, prefix, (val) => applyScientificRename(file, prefix, val)).open();
  };
  let alignMode = localStorage.getItem("kf_align_mode") || "left";
  let kfImgCaption = localStorage.getItem("kf_img_caption") === "1";
  if (kfImgCaption) document.body.classList.add("metion-img-caption");
  let kfFontSize = Number(localStorage.getItem("kf_font_size") || "16");
  let kfLineWidth = Number(localStorage.getItem("kf_line_width") || "860");
  let kfZenOpacity = Number(localStorage.getItem("kf_zen_opacity") || "0.96");
  const DEFAULT_PRESETS = [
    { id: "p1", name: "\u9ED8\u8BA4", align: "left", fontSize: 16, lineWidth: 860, zenOpacity: 0.96, indent: false, imgCaption: false },
    { id: "p2", name: "\u914D\u7F6E2", align: "center", fontSize: 17, lineWidth: 680, zenOpacity: 0.95, indent: false, imgCaption: true },
    { id: "p3", name: "\u914D\u7F6E3", align: "justify", fontSize: 16, lineWidth: 820, zenOpacity: 0.96, indent: true, imgCaption: false },
    { id: "p4", name: "\u914D\u7F6E4", align: "left", fontSize: 18, lineWidth: 960, zenOpacity: 0.9, indent: false, imgCaption: true }
  ];
  let kfPresets;
  try {
    const rawP = localStorage.getItem("kf_typo_presets_v1");
    kfPresets = rawP ? JSON.parse(rawP) : structuredClone(DEFAULT_PRESETS);
    if (!Array.isArray(kfPresets) || kfPresets.length !== 4) kfPresets = structuredClone(DEFAULT_PRESETS);
  } catch {
    kfPresets = structuredClone(DEFAULT_PRESETS);
  }
  let kfActivePresetId = localStorage.getItem("kf_typo_active_preset") || "p1";
  const savePresets = () => localStorage.setItem("kf_typo_presets_v1", JSON.stringify(kfPresets));
  const applyTypographyVars = () => {
    document.documentElement.style.setProperty("--kf-font-size", `${kfFontSize}px`);
    document.documentElement.style.setProperty("--kf-line-width", `${kfLineWidth}px`);
    document.documentElement.style.setProperty("--kf-zen-opacity", String(kfZenOpacity));
  };
  applyTypographyVars();
  const applyAlignMode = (mode) => {
    alignMode = mode;
    localStorage.setItem("kf_align_mode", mode);
    document.body.classList.remove("metion-align-left", "metion-align-center", "metion-align-right", "metion-align-justify");
    if (mode !== "left") document.body.classList.add(`metion-align-${mode}`);
    syncActionStates();
  };
  applyAlignMode(alignMode);
  const applyPreset = (p) => {
    kfActivePresetId = p.id;
    localStorage.setItem("kf_typo_active_preset", p.id);
    kfFontSize = Number(p.fontSize || 16);
    kfLineWidth = Number(p.lineWidth || 860);
    kfZenOpacity = Number(p.zenOpacity || 0.96);
    localStorage.setItem("kf_font_size", String(kfFontSize));
    localStorage.setItem("kf_line_width", String(kfLineWidth));
    localStorage.setItem("kf_zen_opacity", String(kfZenOpacity));
    applyTypographyVars();
    applyAlignMode(p.align || "left");
    document.body.classList.toggle("metion-indent-2em", Boolean(p.indent));
    document.body.classList.toggle("metion-img-caption", Boolean(p.imgCaption));
    localStorage.setItem("kf_img_caption", p.imgCaption ? "1" : "0");
    syncActionStates();
  };
  const togglePoem = () => {
    const next = alignMode === "center" ? "left" : "center";
    applyAlignMode(next);
    new obsidian.Notice(next === "center" ? "\u{1F4DD} \u5DF2\u5207\u6362\u4E3A\u5C45\u4E2D\u5BF9\u9F50\uFF08\u5199\u8BD7\uFF09" : "\u5DF2\u6062\u590D\u5DE6\u5BF9\u9F50");
  };
  const openTypographyCapsule = (anchorBtn) => {
    const existing = document.getElementById("kf-typo-popover");
    if (existing) {
      existing.remove();
      return;
    }
    const pop = document.createElement("div");
    pop.id = "kf-typo-popover";
    const render = () => {
      pop.innerHTML = "";
      const l1 = document.createElement("div");
      l1.className = "kf-typo-label";
      l1.textContent = "\u5BF9\u9F50\u65B9\u5F0F";
      pop.appendChild(l1);
      const row1 = document.createElement("div");
      row1.className = "kf-typo-pills";
      [
        { id: "left", label: "\u5DE6\u5BF9\u9F50" },
        { id: "center", label: "\u5C45\u4E2D" },
        { id: "right", label: "\u53F3\u5BF9\u9F50" },
        { id: "justify", label: "\u4E24\u7AEF" }
      ].forEach((opt) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `kf-typo-pill ${alignMode === opt.id ? "active" : ""}`;
        b.textContent = opt.label;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          applyAlignMode(opt.id);
          render();
        });
        row1.appendChild(b);
      });
      pop.appendChild(row1);
      const l2 = document.createElement("div");
      l2.className = "kf-typo-label";
      l2.textContent = "\u6392\u7248\u4E0E\u6A21\u5F0F";
      pop.appendChild(l2);
      const row2 = document.createElement("div");
      row2.className = "kf-typo-pills";
      const extras = [
        {
          label: "\u7F29\u8FDB 2em",
          active: () => document.body.classList.contains("metion-indent-2em"),
          onClick: () => document.body.classList.toggle("metion-indent-2em")
        },
        {
          label: "\u7B80\u6613\u805A\u7126",
          active: () => document.body.classList.contains("metion-focus-mode"),
          onClick: () => toggleFocus()
        },
        {
          label: "\u590D\u6742\u805A\u7126(\u6253\u5B57\u673A)",
          active: () => typewriterEnabled,
          onClick: () => toggleTypewriter()
        },
        {
          label: "\u7985\u6A21\u5F0F\u80CC\u666F",
          active: () => document.body.classList.contains("metion-zen-mode"),
          onClick: () => toggleZen()
        },
        {
          label: "\u56FE\u7247\u540D",
          active: () => document.body.classList.contains("metion-img-caption"),
          onClick: () => {
            const on = document.body.classList.toggle("metion-img-caption");
            localStorage.setItem("kf_img_caption", on ? "1" : "0");
          }
        }
      ];
      extras.forEach((ext) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `kf-typo-pill ${ext.active() ? "active" : ""}`;
        b.textContent = ext.label;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          ext.onClick();
          syncActionStates();
          render();
        });
        row2.appendChild(b);
      });
      pop.appendChild(row2);
      const l3 = document.createElement("div");
      l3.className = "kf-typo-label";
      l3.textContent = "\u5C3A\u5BF8\u4E0E\u900F\u660E\u5EA6";
      pop.appendChild(l3);
      const addSlider = (name, min, max, step, val, unit, onInput) => {
        const sRow = document.createElement("div");
        sRow.className = "kf-typo-slider-row";
        const left = document.createElement("span");
        left.textContent = name;
        const right = document.createElement("span");
        right.className = "kf-typo-muted";
        right.style.minWidth = "44px";
        right.style.textAlign = "right";
        right.textContent = `${val}${unit}`;
        const range = document.createElement("input");
        range.type = "range";
        range.min = String(min);
        range.max = String(max);
        range.step = String(step);
        range.value = String(val);
        range.addEventListener("input", () => {
          const v = Number(range.value);
          right.textContent = `${v}${unit}`;
          onInput(v);
          applyTypographyVars();
        });
        sRow.appendChild(left);
        sRow.appendChild(range);
        sRow.appendChild(right);
        pop.appendChild(sRow);
      };
      addSlider("\u5B57\u4F53\u5927\u5C0F", 13, 22, 1, kfFontSize, "px", (v) => {
        kfFontSize = v;
        localStorage.setItem("kf_font_size", String(v));
      });
      addSlider("\u6B63\u6587\u5BBD\u5EA6", 600, 1100, 20, kfLineWidth, "px", (v) => {
        kfLineWidth = v;
        localStorage.setItem("kf_line_width", String(v));
      });
      addSlider("\u7985\u7A97\u900F\u660E", 0.65, 1, 0.05, kfZenOpacity, "", (v) => {
        kfZenOpacity = v;
        localStorage.setItem("kf_zen_opacity", String(v));
      });
      const l4 = document.createElement("div");
      l4.className = "kf-typo-label";
      l4.innerHTML = "<span>\u914D\u7F6E\u6A21\u677F</span>";
      pop.appendChild(l4);
      const row4 = document.createElement("div");
      row4.className = "kf-typo-pills";
      kfPresets.forEach((p) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `kf-typo-pill ${kfActivePresetId === p.id ? "active" : ""}`;
        b.textContent = p.name;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          applyPreset(p);
          render();
        });
        row4.appendChild(b);
      });
      pop.appendChild(row4);
      const actRow = document.createElement("div");
      actRow.className = "kf-typo-actions";
      const mkMini = (text, fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "kf-typo-mini-btn";
        b.textContent = text;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          fn();
        });
        return b;
      };
      actRow.appendChild(mkMini("\u5B58\u5165\u5F53\u524D\u6A21\u677F", () => {
        const cur = kfPresets.find((x) => x.id === kfActivePresetId) || kfPresets[0];
        cur.align = alignMode;
        cur.fontSize = kfFontSize;
        cur.lineWidth = kfLineWidth;
        cur.zenOpacity = kfZenOpacity;
        cur.indent = document.body.classList.contains("metion-indent-2em");
        cur.imgCaption = document.body.classList.contains("metion-img-caption");
        savePresets();
        new obsidian.Notice(`\u2705 \u5DF2\u4FDD\u5B58\u5230\u300C${cur.name}\u300D`);
      }));
      actRow.appendChild(mkMini("\u91CD\u547D\u540D\u6A21\u677F", () => {
        const cur = kfPresets.find((x) => x.id === kfActivePresetId) || kfPresets[0];
        new KnowFlowRenameModal(app, cur.name, "", async (val) => {
          cur.name = val.slice(0, 8);
          savePresets();
          render();
        }).open();
      }));
      actRow.appendChild(mkMini("\u8FD8\u539F\u9ED8\u8BA4", () => {
        const def = structuredClone(DEFAULT_PRESETS[0]);
        kfPresets[0] = def;
        savePresets();
        applyPreset(def);
        render();
        new obsidian.Notice("\u21A9\uFE0F \u5DF2\u8FD8\u539F\u9ED8\u8BA4\u6392\u7248\u914D\u7F6E");
      }));
      if (document.body.classList.contains("metion-zen-mode")) {
        actRow.appendChild(mkMini("\u6362\u80CC\u666F", () => {
          zenBgIdx = (zenBgIdx + 1) % ZEN_BACKGROUNDS.length;
          localStorage.setItem("kf_zen_bg_idx", String(zenBgIdx));
          applyZenBackground();
        }));
        actRow.appendChild(mkMini(zenSoundOn ? "\u5173\u767D\u566A\u97F3" : "\u5F00\u767D\u566A\u97F3", () => {
          zenSoundOn = !zenSoundOn;
          syncZenAudio();
          render();
        }));
        actRow.appendChild(mkMini("\u9000\u51FA\u7985\u6A21\u5F0F", () => {
          pop.remove();
          toggleZen();
        }));
      }
      pop.appendChild(actRow);
    };
    render();
    pop.style.zIndex = "9999";
    document.body.appendChild(pop);
    const rect = anchorBtn.getBoundingClientRect();
    pop.style.top = `${Math.round(rect.bottom + 8)}px`;
    pop.style.right = `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`;
    const closeOnOutside = (e) => {
      if (!pop.contains(e.target) && e.target !== anchorBtn && !anchorBtn.contains(e.target)) {
        pop.remove();
        document.removeEventListener("mousedown", closeOnOutside, true);
      }
    };
    setTimeout(() => document.addEventListener("mousedown", closeOnOutside, true), 0);
  };
  const toggleZen = () => {
    const active = document.body.classList.toggle("metion-zen-mode");
    const leftSplit = app.workspace.leftSplit;
    const rightSplit = app.workspace.rightSplit;
    if (active) {
      exitTypewriterForSimpleFocus();
      // 禅模式仅启用简易打字机音效，不应用 3D 可视化舞台
      visualKeyboardEnabled = false;
      localStorage.setItem("kf_visual_keyboard", "0");
      syncVisualKeyboard();
      zenSavedSidebars = {
        left: Boolean(leftSplit?.collapsed),
        right: Boolean(rightSplit?.collapsed)
      };
      leftSplit?.collapse?.();
      rightSplit?.collapse?.();
      ensureZenDock();
      applyZenBackground();
      syncZenAudio();
    } else {
      syncZenAudio();
      if (zenSavedSidebars) {
        if (!zenSavedSidebars.left) leftSplit?.expand?.();
        if (!zenSavedSidebars.right) rightSplit?.expand?.();
        zenSavedSidebars = null;
      }
    }
    syncActionStates();
    new obsidian.Notice(active ? "已开启禅模式（简易打字机音效 · 无可视化效果）" : "已退出禅模式");
  };
  const refreshFocusToc = () => {
    let toc = document.getElementById("kf-focus-toc");
    if (!document.body.classList.contains("metion-focus-mode")) {
      if (toc) toc.style.display = "none";
      return;
    }
    if (!toc) {
      toc = document.createElement("div");
      toc.id = "kf-focus-toc";
      const handle = document.createElement("div");
      handle.id = "kf-focus-toc-handle";
      const panel = document.createElement("div");
      panel.id = "kf-focus-toc-panel";
      toc.appendChild(handle);
      toc.appendChild(panel);
      document.body.appendChild(toc);
    }
    toc.style.display = "flex";
    const panel = toc.querySelector("#kf-focus-toc-panel");
    if (!panel) return;
    panel.innerHTML = '<div class="kf-toc-title">\u76EE\u5F55\u5BFC\u822A\uFF08\u70B9\u51FB\u8DF3\u8F6C\uFF09</div>';
    const view = app.workspace.getActiveViewOfType?.(obsidian.MarkdownView);
    const file = view?.file ?? app.workspace.getActiveFile?.();
    const headings = file ? app.metadataCache?.getFileCache?.(file)?.headings || [] : [];
    if (headings.length === 0) {
      const empty = document.createElement("div");
      empty.className = "kf-zen-muted";
      empty.textContent = "\u5F53\u524D\u6587\u6863\u6682\u65E0\u6807\u9898\u76EE\u5F55";
      panel.appendChild(empty);
      return;
    }
    headings.forEach((h) => {
      const item = document.createElement("div");
      item.className = "kf-toc-item";
      item.style.paddingLeft = `${8 + (h.level - 1) * 12}px`;
      item.textContent = h.heading;
      item.addEventListener("click", () => {
        const activeView = app.workspace.getActiveViewOfType?.(obsidian.MarkdownView);
        if (!activeView) return;
        const line = h.position?.start?.line ?? 0;
        if (activeView.getMode?.() === "source" && activeView.editor) {
          activeView.editor.setCursor({ line, ch: 0 });
          activeView.editor.scrollIntoView({ from: { line, ch: 0 }, to: { line: line + 1, ch: 0 } }, true);
        } else {
          const hs = activeView.previewMode?.containerEl?.querySelectorAll?.("h1,h2,h3,h4,h5,h6");
          const targetEl = Array.from(hs || []).find((el) => el.textContent?.trim() === h.heading.trim());
          targetEl?.scrollIntoView?.({ behavior: "smooth", block: "start" });
        }
      });
      panel.appendChild(item);
    });
  };
  const injectImageCaptions = () => {
    const activeView = app.workspace.getActiveViewOfType?.(obsidian.MarkdownView);
    const rootEl = activeView?.containerEl;
    if (!rootEl) return;
    rootEl.querySelectorAll(".image-embed").forEach((embed) => {
      const srcAttr = embed.getAttribute("src") || embed.getAttribute("alt") || "";
      const rawName = srcAttr.split("/").pop() || "";
      const shortName = rawName.replace(/\.[^.]+$/, "") || rawName;
      let cap = embed.querySelector(":scope > .kf-img-caption");
      if (!cap) {
        cap = document.createElement("div");
        cap.className = "kf-img-caption";
        cap.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const curFile = app.workspace.getActiveFile?.();
          const imgFile = curFile ? app.metadataCache?.getFirstLinkpathDest?.(srcAttr, curFile.path) : null;
          if (!imgFile) {
            new obsidian.Notice("\u26A0\uFE0F \u4EC5\u652F\u6301\u91CD\u547D\u540D\u672C\u5730\u56FE\u7247\u6587\u4EF6");
            return;
          }
          new KnowFlowRenameModal(app, imgFile.basename, "", async (newBase) => {
            const ext = imgFile.extension ? `.${imgFile.extension}` : "";
            const dir = imgFile.parent?.path ?? "";
            const target = dir ? `${dir}/${newBase}${ext}` : `${newBase}${ext}`;
            if (target !== imgFile.path) {
              await (app.fileManager?.renameFile ? app.fileManager.renameFile(imgFile, target) : app.vault.rename(imgFile, target));
              new obsidian.Notice(`\u{1F5BC}\uFE0F \u56FE\u7247\u5DF2\u91CD\u547D\u540D\u4E3A\u300C${newBase}\u300D`);
              setTimeout(injectImageCaptions, 200);
            }
          }).open();
        });
        embed.appendChild(cap);
      }
      cap.textContent = shortName;
      cap.title = `\u70B9\u51FB\u91CD\u547D\u540D\u56FE\u7247\uFF1A${rawName}`;
    });
  };
  const saveAndCollapseSidebarsForNocturne = () => {
    const leftSplit = app.workspace.leftSplit;
    const rightSplit = app.workspace.rightSplit;
    if (!tnSavedSidebars) {
      tnSavedSidebars = {
        left: Boolean(leftSplit?.collapsed),
        right: Boolean(rightSplit?.collapsed)
      };
    }
    leftSplit?.collapse?.();
    rightSplit?.collapse?.();
  };
  const restoreSidebarsFromNocturne = () => {
    const leftSplit = app.workspace.leftSplit;
    const rightSplit = app.workspace.rightSplit;
    if (tnSavedSidebars) {
      if (!tnSavedSidebars.left) leftSplit?.expand?.();
      if (!tnSavedSidebars.right) rightSplit?.expand?.();
      tnSavedSidebars = null;
    }
  };
  const exitZenAndSimpleFocusForTypewriter = () => {
    if (document.body.classList.contains("metion-zen-mode")) {
      document.body.classList.remove("metion-zen-mode");
      syncZenAudio();
      document.documentElement.style.removeProperty("--kf-zen-bg");
      document.getElementById("kf-zen-dock")?.remove();
      zenSavedSidebars = null;
    }
    if (document.body.classList.contains("metion-focus-mode")) {
      document.body.classList.remove("metion-focus-mode");
      refreshFocusToc();
    }
  };
  const exitTypewriterForSimpleFocus = () => {
    if (!typewriterEnabled) return;
    typewriterEnabled = false;
    localStorage.setItem("kf_typewriter_on", "0");
    tnSavedSidebars = null;
    document.getElementById("kf-tw-menu")?.remove();
    syncVisualKeyboard();
  };
  const toggleFocus = () => {
    const active = document.body.classList.toggle("metion-focus-mode");
    if (active) {
      if (typewriterEnabled) {
        typewriterEnabled = false;
        localStorage.setItem("kf_typewriter_on", "0");
        restoreSidebarsFromNocturne();
        syncVisualKeyboard();
      }
    }
    refreshFocusToc();
    syncActionStates();
    new obsidian.Notice(active ? "\u{1F3AF} \u5DF2\u5F00\u542F\u7B80\u6613\u805A\u7126\u6A21\u5F0F\uFF08\u5DE6\u8FB9\u7F18\u60AC\u505C\u53EF\u770B\u76EE\u5F55\uFF09" : "\u5DF2\u5173\u95ED\u7B80\u6613\u805A\u7126\u6A21\u5F0F");
  };
  const toggleTypewriter = () => {
    typewriterEnabled = !typewriterEnabled;
    localStorage.setItem("kf_typewriter_on", typewriterEnabled ? "1" : "0");
    if (typewriterEnabled) {
      exitZenAndSimpleFocusForTypewriter();
      if (!visualKeyboardEnabled) {
        visualKeyboardEnabled = true;
        localStorage.setItem("kf_visual_keyboard", "1");
      }
      saveAndCollapseSidebarsForNocturne();
      setTimeout(() => {
        if (!typewriterEnabled) return;
        syncVisualKeyboard();
        centerActiveLine();
      }, 180);
    } else {
      restoreSidebarsFromNocturne();
      syncVisualKeyboard();
    }
    syncActionStates();
    new obsidian.Notice(typewriterEnabled ? "已开启打字机聚焦模式" : "已退出打字机聚焦模式");
  };
  const injectViewActions = () => {
    app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view?.getViewType?.() !== "markdown") return;
      const actionsEl = leaf.view.containerEl?.querySelector?.(".view-actions");
      if (!actionsEl || actionsEl.querySelector(".knowflow-view-action")) return;
      const defs = [
        { key: "rename", icon: "pencil", title: "KnowFlow\uFF1A\u6309\u9996\u884C\u6807\u9898\u540C\u6B65\u91CD\u547D\u540D\uFF08\u226412\u5B57\uFF09", fn: () => { void renameFromFirstLineNow(); } },
        { key: "yaml", icon: "eye", title: "KnowFlow\uFF1A\u663E\u793A/\u9690\u85CF YAML", fn: toggleYaml },
        { key: "focus", icon: "target", title: "KnowFlow\uFF1A\u7B80\u6613\u805A\u7126\u6A21\u5F0F", fn: toggleFocus },
        { key: "typewriter", icon: "keyboard", title: "KnowFlow\uFF1A\u590D\u6742\u805A\u7126\uFF08\u6253\u5B57\u673A Nocturne\uFF09", fn: toggleTypewriter },
        { key: "poem", icon: "align-center", title: "KnowFlow\uFF1A\u6392\u7248\u4E0E\u805A\u7126\u6A21\u677F", fn: (btn) => openTypographyCapsule(btn) },
        { key: "zen", icon: "maximize-2", title: "KnowFlow\uFF1A\u7985\u6A21\u5F0F\uFF08\u7B80\u6613\u80CC\u666F\u7A97\uFF09", fn: toggleZen }
      ];
      const anchor = actionsEl.firstChild;
      for (const def of defs) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "clickable-icon view-action knowflow-view-action";
        btn.setAttribute("aria-label", def.title);
        btn.setAttribute("data-kf-action", def.key);
        obsidian.setIcon(btn, def.icon);
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          def.fn(btn);
        });
        actionsEl.insertBefore(btn, anchor);
      }
    });
    syncActionStates();
  };
  app.workspace.onLayoutReady(() => {
    injectViewActions();
    refreshFocusToc();
    injectImageCaptions();
    if (typewriterEnabled && visualKeyboardEnabled) {
      exitZenAndSimpleFocusForTypewriter();
      saveAndCollapseSidebarsForNocturne();
      setTimeout(() => syncVisualKeyboard(), 180);
    }
  });
  plugin.registerEvent(app.workspace.on("active-leaf-change", () => {
    injectViewActions();
    refreshFocusToc();
    setTimeout(injectImageCaptions, 120);
    if (typewriterEnabled && visualKeyboardEnabled) {
      setTimeout(() => {
        updateNameplateStats();
        syncTypeHeadPosition();
      }, 80);
    }
  }));
  plugin.registerEvent(app.workspace.on("layout-change", () => {
    injectViewActions();
    refreshFocusToc();
    setTimeout(injectImageCaptions, 120);
    if (typewriterEnabled && visualKeyboardEnabled) {
      scheduleStageResize();
    }
  }));
  plugin.registerEvent(app.metadataCache.on("changed", () => {
    refreshFocusToc();
    setTimeout(injectImageCaptions, 120);
  }));
  plugin.addCommand({
    id: "knowflow-toggle-yaml-container",
    name: "\u{1F441}\uFE0F \u5207\u6362\u663E\u793A/\u9690\u85CF YAML \u5C5E\u6027\u680F",
    callback: toggleYaml
  });
  if (localStorage.getItem("kf_tn_upgrade_v2") !== "1") {
    localStorage.setItem("kf_tn_upgrade_v2", "1");
    localStorage.setItem("kf_typewriter_on", "1");
    localStorage.setItem("kf_visual_keyboard", "1");
  }
  let typewriterEnabled = localStorage.getItem("kf_typewriter_on") !== "0";
  let visualKeyboardEnabled = localStorage.getItem("kf_visual_keyboard") !== "0";
  let tnThemeId = localStorage.getItem("kf_tn_theme") || "paper-and-ink";
  let tnPaperId = localStorage.getItem("kf_tn_paper") || "onionskin";
  let tnLightSource = localStorage.getItem("kf_tn_light_source") || "theme";
  let tnLampOn = localStorage.getItem("kf_tn_lamp") !== "0";
  let tnParticlesOn = localStorage.getItem("kf_tn_particles") !== "0";
  let tnTypeSize = Number(localStorage.getItem("kf_tn_type_size") || "15");
  let tnLineHeight = Number(localStorage.getItem("kf_tn_line_height") || "1.45");
  let tnIntensity = Number(localStorage.getItem("kf_tn_intensity") || "1");
  let tnSpread = Number(localStorage.getItem("kf_tn_spread") || "74");
  let tnReach = Number(localStorage.getItem("kf_tn_reach") || "1");
  let tnSoftness = Number(localStorage.getItem("kf_tn_softness") || "0.65");
  let tnDust = Number(localStorage.getItem("kf_tn_dust") || "0.38");
  let tnGrain = Number(localStorage.getItem("kf_tn_grain") || "0.44");
  let tnTextureDepth = Number(localStorage.getItem("kf_tn_texture") || "1");
  let tnImpression = Number(localStorage.getItem("kf_tn_impression") || "0.8");
  let tnSavedSidebars = null;
  let zenSavedSidebars = null;
  let nocturneMachine = null;
  let nocturneReady = false;
  let nocturneRaf = 0;
  let nocturneSpec = null;
  let nocturnePaperLight = null;
  let nocturneGlowLayer = null;
  let nocturnePullCord = null;
  let nocturneHost = null;
  let nocturneResizeObserver = null;
  let nocturneLastSize = "";
  let nocturneLastTime = 0;
  let nocturneLastAmbient = 0;
  let nocturneDrawnLight = "";
  let nocturneDrawnMachine = "";

  // 1:1 物理弹簧状态（carriage-physics.ts + stage-controller.ts）
  const STRIKE_SPRING = { frequency: 9, damping: 0.5 };
  const VIBRATOR_SPRING = { frequency: 10, damping: 0.6 };
  const PLATEN_SPRING = { frequency: 6, damping: 0.9 };
  const STRIKE_TRAVEL = 3.5;
  const VIBRATOR_LIFT = 7;
  const LINE_FEED_DEGREES = 10;
  const restBody = () => ({ position: 0, velocity: 0 });
  const isBodyMoving = (b, target = 0) => b.position !== target || b.velocity !== 0;

  let tnCarriage = { position: 400, velocity: 0 };
  let tnTargetX = 400;
  let tnReturning = false;
  let tnSway = restBody();
  let tnStrike = restBody();
  let tnVibrator = restBody();
  let tnPlaten = restBody();
  let tnPlatenTarget = 0;
  let tnSpool = 0;
  let tnCursorSheet = null;
  let tnLastRig = null;

  const nocturneState = {
    headX: 400,
    targetHeadX: 400,
    sway: 0,
    strike: 0,
    vibrator: 0,
    spool: 0,
    platenTurn: 0,
    lamp: tnLampOn,
    intensity: 1.0,
    dialAngle: 0,
    exitPress: 0
  };
  const loadNocturneStageMod = () => {
    try {
      const pathMod = require("path");
      const stagePath = pathMod.join(app.vault.adapter.basePath, app.vault.configDir, "plugins/knowflow/nocturne-stage.js");
      return require(stagePath);
    } catch (err) {
      console.error("[KnowFlow] Failed to load nocturne-stage.js:", err);
      return null;
    }
  };
  const getNocturneHost = () => document.querySelector(".workspace-split.mod-root") || document.body;
  const clampNumber = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const applyNocturneThemeVars = (stageMod, layout, theme, paper) => {
    const effectivePaper = tnPaperId === "onionskin" && theme.id !== "paper-and-ink"
      ? { ...paper, paper: theme.palette.paper, ink: theme.palette.ink, cursor: theme.palette.cursor, selection: theme.palette.selection, appearance: theme.appearance }
      : paper;
    const s = document.body.style;
    s.setProperty("--kf-tn-room", theme.palette.room);
    s.setProperty("--kf-tn-room-edge", theme.palette.roomEdge);
    s.setProperty("--kf-tn-paper", effectivePaper.paper);
    s.setProperty("--kf-tn-paper-edge", theme.palette.paperEdge);
    s.setProperty("--kf-tn-paper-shadow", theme.palette.paperShadow);
    s.setProperty("--kf-tn-ink", effectivePaper.ink);
    s.setProperty("--kf-tn-ink-muted", theme.palette.inkMuted);
    s.setProperty("--kf-tn-accent", theme.palette.accent);
    s.setProperty("--kf-tn-cursor", effectivePaper.cursor);
    s.setProperty("--kf-tn-selection", effectivePaper.selection);
    s.setProperty("--kf-tn-sheet-width", `${layout.sheet.width}px`);
    s.setProperty("--kf-tn-bottom-pad", `${Math.max(200, Math.round(layout.machineHeight + 36))}px`);
    s.setProperty("--kf-tn-font-size", `${tnTypeSize}px`);
    s.setProperty("--kf-tn-line-height", String(tnLineHeight));
    s.setProperty("--kf-tn-impression-blur", `${(tnImpression * 0.45).toFixed(2)}px`);
    s.setProperty("--kf-tn-impression-alpha", `${(tnImpression * 0.32).toFixed(2)}`);
    document.body.classList.toggle("kf-nocturne-dark-paper", effectivePaper.appearance === "dark");
    return effectivePaper;
  };
  const computeNocturneSpec = () => {
    const stageMod = loadNocturneStageMod();
    const host = getNocturneHost();
    const W = Math.max(420, host?.clientWidth || window.innerWidth);
    const H = Math.max(360, host?.clientHeight || window.innerHeight);
    const layout = stageMod ? stageMod.stageLayout(W, H, true, 0) : {
      width: W, height: H, machine: true, machineHeight: 210, machineTop: H - 210,
      sheet: { x: Math.round(W * 0.14), y: -12, width: Math.round(W * 0.72), height: H - 148 },
      margin: Math.round(W * 0.14), platen: { left: Math.round(W * 0.1), right: Math.round(W * 0.9) },
      platenY: H - 160, platenRadius: 25, bailY: H - 193,
      text: { x: Math.round(W * 0.14), y: 0, width: Math.round(W * 0.72), height: H - 209 }
    };
    const theme = stageMod?.THEMES?.[tnThemeId] || stageMod?.THEMES?.["paper-and-ink"];
    const basePaper = stageMod?.PAPERS?.[tnPaperId] || stageMod?.PAPERS?.onionskin;
    const paper = stageMod ? applyNocturneThemeVars(stageMod, layout, theme, basePaper) : basePaper;
    const cellW = 8.8;
    const gridLeft = Math.max(layout.platen.left + 20, layout.sheet.x + 28);
    const cols = Math.max(20, Math.floor((layout.sheet.width - 56) / cellW));
    const effectiveSource = tnLightSource === "theme" ? (theme?.light?.source || "carriage") : tnLightSource;
    return {
      layout,
      pixelRatio: Math.min(1.5, window.devicePixelRatio || 1),
      quality: "medium",
      grid: { left: gridLeft, cols, cellWidth: cellW },
      theme: {
        room: theme?.palette?.room || "#241a14",
        light: theme?.light?.color || "#ffd29a",
        source: effectiveSource,
        trim: theme?.scene?.trim || "#c9a35c",
        environment: theme?.scene?.environment ?? 0.55,
        exposure: theme?.scene?.exposure ?? 1.0
      },
      paper: { color: paper?.paper || "#f4ecdb", appearance: paper?.appearance || "light" },
      serif: '"EB Garamond", "Songti TC", Georgia, serif',
      hideBrandText: true,
      _themeObj: theme,
      _paperObj: paper
    };
  };
  const buildCurrentRig = (stageMod) => {
    if (!nocturneSpec || !nocturneSpec._themeObj) return null;
    const { layout, _themeObj: theme } = nocturneSpec;
    const sheetHeadX = clampNumber(
      tnCarriage.position - layout.sheet.x,
      20,
      Math.max(40, layout.sheet.width - 20)
    );
    const railY = Math.max(40, layout.bailY - layout.sheet.y + 12);
    return stageMod.buildLightRig(
      {
        source: tnLightSource,
        intensity: tnIntensity,
        spread: tnSpread,
        aim: 0,
        reach: tnReach,
        softness: tnSoftness,
        position: theme.light.position,
        window: { columns: 3, rows: 2, slant: 0, x: 0.34, y: 0.23 }
      },
      theme,
      { width: layout.sheet.width, height: layout.sheet.height, headX: sheetHeadX, railY }
    );
  };
  const renderPaperAndGlow = (now = performance.now(), renderPaper = true, renderGlow = true) => {
    if (!nocturneSpec || !nocturneSpec._themeObj || !nocturneSpec._paperObj) return;
    const stageMod = loadNocturneStageMod();
    if (!stageMod) return;
    const { layout, _themeObj: theme, _paperObj: paper } = nocturneSpec;
    const rig = buildCurrentRig(stageMod);
    if (!rig) return;
    tnLastRig = rig;
    const isDark = paper.appearance === "dark";
    const tintUnit = stageMod.hexToUnit(theme.light.color);
    const movingGrain = tnLampOn && tnGrain >= 0.2;

    if (renderPaper && nocturnePaperLight) {
      const floor = Math.max(stageMod.ambientFloor(paper.ink, paper.paper, 4.5), isDark ? 0.62 : 0.52);
      const ambient = Math.min(1, Math.max(floor, 1 - theme.light.shade * (0.55 + 0.45 * tnIntensity)));
      const room = stageMod.hexToUnit(theme.palette.room);
      const str = rig.source === "moonlight" ? 0.75 : 0.4;
      const tComp = (c) => 1 + (0.6 + c * 1.5 - 1) * str;
      nocturnePaperLight.render({
        rig,
        lamp: tnLampOn,
        tint: tintUnit,
        ambient,
        ambientTint: [tComp(room[0]), tComp(room[1]), tComp(room[2])],
        relief: tnTextureDepth,
        grain: tnGrain,
        time: movingGrain ? now * 0.001 : 0,
        soft: false
      });
    }

    if (renderGlow && nocturneGlowLayer) {
      const rgbArr = tintUnit.map((c) => Math.round(c * 255));
      let poolArr = rgbArr;
      if (isDark) {
        const sc = stageMod.hexToUnit(paper.paper);
        poolArr = tintUnit.map((c, i) => Math.min(255, Math.round(c * sc[i] * 600)));
      }
      nocturneGlowLayer.render({
        rig,
        lamp: tnLampOn,
        rgb: rgbArr.join(", "),
        poolRgb: poolArr.join(", "),
        appearance: paper.appearance,
        intensity: tnIntensity,
        particles: tnParticlesOn ? tnDust : 0,
        cursorGlow: 0.35,
        cursor: tnCursorSheet,
        time: now * 0.001
      });
    }
  };
  const getTopHeaderOffset = () => {
    if (document.body.classList.contains("is-fullscreen") || document.fullscreenElement) return 0;
    const hdr = document.querySelector(".workspace-split.mod-root .workspace-tab-header-container");
    const h = hdr?.getBoundingClientRect?.().height || 0;
    return h > 0 ? Math.round(h) : 0;
  };
  const positionStageLayers = () => {
    if (!nocturneSpec) return;
    const { layout } = nocturneSpec;
    const topOffset = getTopHeaderOffset();
    const topPx = `${Math.max(topOffset, layout.sheet.y)}px`;
    const leftPx = `${layout.sheet.x}px`;
    const widthPx = `${layout.sheet.width}px`;
    const heightPx = `${Math.max(80, layout.sheet.height - topOffset)}px`;
    for (const id of ["kf-nocturne-sheet-bg", "kf-nocturne-paper-light", "kf-nocturne-glow"]) {
      const el = document.getElementById(id);
      if (el) {
        el.style.left = leftPx;
        el.style.top = topPx;
        el.style.width = widthPx;
        el.style.height = heightPx;
      }
    }
    const cordEl = document.getElementById("kf-nocturne-pull-cord");
    if (cordEl) {
      cordEl.style.top = `${topOffset}px`;
    }
    syncHardwareControlsPosition();
  };
  const syncHardwareControlsPosition = () => {
    if (!nocturneMachine || typeof nocturneMachine.getMetrics !== "function") return;
    const host = nocturneHost || getNocturneHost();
    const hostRect = host?.getBoundingClientRect?.();
    const m = nocturneMachine.getMetrics();
    if (!hostRect || !m) return;
    const np = document.getElementById("kf-nocturne-nameplate");
    if (np && m.nameplate) {
      np.style.left = `${Math.round(hostRect.left + m.nameplate.x)}px`;
      np.style.top = `${Math.round(hostRect.top + m.nameplate.y)}px`;
    }
    const dialBtn = document.querySelector("#kf-visual-keyboard .kf-vk-settings");
    if (dialBtn && m.studioDial) {
      dialBtn.style.left = `${Math.round(hostRect.left + m.studioDial.x)}px`;
      dialBtn.style.top = `${Math.round(hostRect.top + m.studioDial.y)}px`;
    }
    const exitBtn = document.querySelector("#kf-visual-keyboard .kf-vk-close");
    if (exitBtn && m.exitKey) {
      exitBtn.style.left = `${Math.round(hostRect.left + m.exitKey.x)}px`;
      exitBtn.style.top = `${Math.round(hostRect.top + m.exitKey.y)}px`;
    }
  };
  const buildMachineLook = (st) => [
    Math.round(st.headX * 4),
    Math.round(st.sway * 2000),
    Math.round(st.strike * 40),
    Math.round(st.vibrator * 40),
    Math.round(st.platenTurn * 3600),
    Math.round(st.spool * 100),
    st.lamp
  ].join();
  const scheduleNocturneFrame = () => {
    if (nocturneRaf || !nocturneMachine) return;
    const step = (now) => {
      nocturneRaf = 0;
      if (!nocturneMachine || !typewriterEnabled || !visualKeyboardEnabled) return;
      const stageMod = loadNocturneStageMod();
      if (!stageMod) return;
      const interval = nocturneLastTime ? now - nocturneLastTime : 16;
      const dt = interval ? Math.min(0.05, interval / 1000) : 1 / 60;
      nocturneLastTime = now;

      // 物理更新（完全复刻 stage-controller.ts）
      const prevVel = tnCarriage.velocity;
      const params = tnReturning ? stageMod.CARRIAGE_RETURN : stageMod.ESCAPEMENT;
      tnCarriage = stageMod.stepImpact(tnCarriage, tnTargetX, params, dt);
      const acc = dt > 0 ? (tnCarriage.velocity - prevVel) / dt : 0;
      tnSway = stageMod.stepSway(tnSway, acc, dt);
      if (tnCarriage.position === tnTargetX && tnCarriage.velocity === 0) {
        tnReturning = false;
      }
      const nextStrike = stageMod.stepSpring(tnStrike, 0, STRIKE_SPRING, dt);
      tnStrike = nextStrike.position < 0 ? restBody() : nextStrike;
      tnVibrator = stageMod.stepSpring(tnVibrator, 0, VIBRATOR_SPRING, dt);
      tnPlaten = stageMod.stepSpring(tnPlaten, tnPlatenTarget, PLATEN_SPRING, dt);

      const stillMoving =
        isBodyMoving(tnCarriage, tnTargetX) ||
        isBodyMoving(tnSway) ||
        isBodyMoving(tnStrike) ||
        isBodyMoving(tnVibrator) ||
        isBodyMoving(tnPlaten, tnPlatenTarget);

      nocturneState.headX = tnCarriage.position;
      nocturneState.targetHeadX = tnTargetX;
      nocturneState.sway = tnSway.position;
      nocturneState.strike = tnStrike.position / STRIKE_TRAVEL;
      nocturneState.vibrator = tnVibrator.position / VIBRATOR_LIFT;
      nocturneState.spool = tnSpool;
      nocturneState.platenTurn = tnPlaten.position / 360;
      nocturneState.lamp = tnLampOn;
      nocturneState.intensity = tnIntensity;

      const lightKey = `${Math.round(nocturneState.headX * 4)},${tnLampOn},${tnLightSource},${tnIntensity},${tnSpread},${tnReach},${tnSoftness}`;
      const lightChanged = lightKey !== nocturneDrawnLight;
      const ambientOn = tnLampOn && ((tnParticlesOn && tnDust > 0) || tnGrain >= 0.2);
      const ambientDue = ambientOn && (now - nocturneLastAmbient >= 33);

      if (lightChanged || ambientDue) {
        renderPaperAndGlow(now, lightChanged || (ambientDue && tnGrain >= 0.2), true);
        if (lightChanged) nocturneDrawnLight = lightKey;
        if (ambientDue) nocturneLastAmbient = now;
      }

      const mKey = buildMachineLook(nocturneState);
      if (nocturneReady && mKey !== nocturneDrawnMachine) {
        if (nocturneMachine.render(nocturneState)) {
          nocturneDrawnMachine = mKey;
        }
      }

      if (stillMoving || ambientOn) {
        nocturneRaf = requestAnimationFrame(step);
      } else {
        nocturneLastTime = 0;
      }
    };
    nocturneRaf = requestAnimationFrame(step);
  };
  const destroyNocturne3D = () => {
    if (nocturneRaf) {
      cancelAnimationFrame(nocturneRaf);
      nocturneRaf = 0;
    }
    if (nocturneResizeObserver) {
      try { nocturneResizeObserver.disconnect(); } catch {}
      nocturneResizeObserver = null;
    }
    if (nocturneMachine) {
      try { nocturneMachine.dispose(); } catch {}
      nocturneMachine = null;
    }
    if (nocturnePaperLight) {
      try { nocturnePaperLight.dispose(); } catch {}
      nocturnePaperLight = null;
    }
    if (nocturnePullCord) {
      try { nocturnePullCord.dispose(); } catch {}
      nocturnePullCord = null;
    }
    nocturneGlowLayer = null;
    nocturneReady = false;
    nocturneHost = null;
    nocturneLastSize = "";
    nocturneLastTime = 0;
    nocturneDrawnLight = "";
    nocturneDrawnMachine = "";
    document.getElementById("kf-nocturne-sheet-bg")?.remove();
    document.getElementById("kf-nocturne-paper-light")?.remove();
    document.getElementById("kf-nocturne-glow")?.remove();
    document.getElementById("kf-nocturne-canvas")?.remove();
    document.getElementById("kf-nocturne-pull-cord")?.remove();
    document.getElementById("kf-nocturne-nameplate")?.remove();
    document.getElementById("kf-nocturne-demo-bar")?.remove();
    document.body.classList.remove("kf-nocturne-3d-active", "kf-nocturne-stage-active", "kf-nocturne-dark-paper");
  };
  const toggleNocturneLamp = () => {
    tnLampOn = !tnLampOn;
    localStorage.setItem("kf_tn_lamp", tnLampOn ? "1" : "0");
    nocturneState.lamp = tnLampOn;
    nocturneDrawnLight = "";
    nocturneDrawnMachine = "";
    renderPaperAndGlow(performance.now(), true, true);
    if (nocturneMachine && nocturneReady) {
      nocturneMachine.render(nocturneState);
    }
    scheduleNocturneFrame();
  };
  let nameplateTimer = null;
  const computeDocStats = () => {
    const view = app.workspace.getActiveViewOfType?.(obsidian.MarkdownView);
    const file = view?.file ?? app.workspace.getActiveFile?.();
    const title = file?.basename || "\u672A\u547D\u540D\u6587\u6863";
    let text = "";
    if (view?.editor && typeof view.editor.getValue === "function") {
      text = view.editor.getValue();
    } else if (view?.data) {
      text = view.data;
    }
    const body = text.replace(/^---\s*\n[\s\S]*?\n---\s*(\n|$)/, "");
    const cjkCount = (body.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
    const latinWords = (body.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ").match(/[A-Za-z0-9_]+/g) || []).length;
    const words = cjkCount + latinWords;
    const lines = body ? body.split(/\r?\n/).length : 0;
    return { title, words, lines };
  };
  const updateNameplateStats = () => {
    const np = document.getElementById("kf-nocturne-nameplate");
    if (!np) return;
    const { title, words, lines } = computeDocStats();
    const tEl = np.querySelector(".kf-np-title");
    const sEl = np.querySelector(".kf-np-stats");
    if (tEl) tEl.textContent = title;
    if (sEl) sEl.textContent = `${words} \u5B57 \xB7 ${lines} \u884C`;
  };
  const scheduleNameplateUpdate = () => {
    if (nameplateTimer) clearTimeout(nameplateTimer);
    nameplateTimer = setTimeout(() => {
      nameplateTimer = null;
      updateNameplateStats();
    }, 120);
  };
  let stageResizeTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleStageResize = () => {
    if (!typewriterEnabled || !visualKeyboardEnabled) return;
    const canvasEl = document.getElementById("kf-nocturne-canvas");
    if (canvasEl) canvasEl.style.opacity = "0.86";
    if (stageResizeTimer) clearTimeout(stageResizeTimer);
    stageResizeTimer = setTimeout(() => {
      stageResizeTimer = undefined;
      requestAnimationFrame(rebuildNocturneStage);
    }, 240);
  };
  const rebuildNocturneStage = () => {
    if (!typewriterEnabled || !visualKeyboardEnabled) return;
    if (!nocturneMachine) {
      ensureNocturne3D();
      return;
    }
    const host = getNocturneHost();
    if (host !== nocturneHost) {
      destroyNocturne3D();
      ensureNocturne3D();
      return;
    }
    const sizeKey = `${host.clientWidth}x${host.clientHeight}:${tnThemeId}:${tnPaperId}:${tnLightSource}:${tnTextureDepth}`;
    if (sizeKey === nocturneLastSize) {
      const canvasEl = document.getElementById("kf-nocturne-canvas");
      if (canvasEl) canvasEl.style.opacity = "1";
      return;
    }
    nocturneLastSize = sizeKey;
    nocturneSpec = computeNocturneSpec();
    positionStageLayers();
    updateNameplateStats();
    nocturneReady = false;
    nocturneDrawnLight = "";
    nocturneDrawnMachine = "";
    nocturneMachine.build(nocturneSpec);
    if (nocturneGlowLayer) {
      nocturneGlowLayer.resize(nocturneSpec.layout.sheet.width, nocturneSpec.layout.sheet.height, nocturneSpec.pixelRatio);
    }
    const canvasEl = document.getElementById("kf-nocturne-canvas");
    if (canvasEl) canvasEl.style.opacity = "1";
    // 两帧错峰构建纸张噪点纹理，避免单帧阻塞造成掉帧感
    requestAnimationFrame(() => {
      if (!typewriterEnabled || !visualKeyboardEnabled) return;
      if (nocturnePaperLight && nocturneSpec?._paperObj) {
        nocturnePaperLight.build({
          width: nocturneSpec.layout.sheet.width,
          height: nocturneSpec.layout.sheet.height,
          pixelRatio: nocturneSpec.pixelRatio,
          paper: nocturneSpec._paperObj,
          texture: tnTextureDepth
        });
        renderPaperAndGlow(performance.now(), true, true);
      }
      scheduleNocturneFrame();
    });
  };
  const ensureNocturne3D = () => {
    if (nocturneMachine) return nocturneMachine;
    try {
      const pathMod = require("path");
      const fullPath = pathMod.join(app.vault.adapter.basePath, app.vault.configDir, "plugins/knowflow/nocturne-3d.js");
      const mod = require(fullPath);
      const stageMod = loadNocturneStageMod();
      if (!mod?.createMachine) return null;
      const host = getNocturneHost();
      nocturneHost = host;

      let sheetBg = document.getElementById("kf-nocturne-sheet-bg");
      if (!sheetBg) {
        sheetBg = document.createElement("span");
        sheetBg.id = "kf-nocturne-sheet-bg";
        host.appendChild(sheetBg);
      }

      let lightCanvas = document.getElementById("kf-nocturne-paper-light");
      if (!lightCanvas) {
        lightCanvas = document.createElement("canvas");
        lightCanvas.id = "kf-nocturne-paper-light";
        host.appendChild(lightCanvas);
      }

      let glowCanvas = document.getElementById("kf-nocturne-glow");
      if (!glowCanvas) {
        glowCanvas = document.createElement("canvas");
        glowCanvas.id = "kf-nocturne-glow";
        host.appendChild(glowCanvas);
      }

      let canvas = document.getElementById("kf-nocturne-canvas");
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.id = "kf-nocturne-canvas";
        host.appendChild(canvas);
      }

      nocturneSpec = computeNocturneSpec();
      nocturneLastSize = `${host.clientWidth}x${host.clientHeight}:${tnThemeId}:${tnPaperId}:${tnLightSource}`;
      positionStageLayers();

      const startX = nocturneSpec.grid.left + 40;
      tnCarriage = { position: startX, velocity: 0 };
      tnTargetX = startX;
      nocturneState.headX = startX;
      nocturneState.targetHeadX = startX;
      nocturneState.lamp = tnLampOn;
      nocturneReady = false;
      nocturneDrawnLight = "";
      nocturneDrawnMachine = "";

      if (stageMod) {
        nocturneGlowLayer = stageMod.createGlowLayer(glowCanvas);
        nocturneGlowLayer.resize(nocturneSpec.layout.sheet.width, nocturneSpec.layout.sheet.height, nocturneSpec.pixelRatio);
      }

      if (stageMod && !nocturnePaperLight) {
        nocturnePaperLight = stageMod.createPaperLight(lightCanvas, () => {
          nocturneDrawnLight = "";
          renderPaperAndGlow(performance.now(), true, true);
        });
        if (nocturnePaperLight && nocturneSpec._paperObj) {
          nocturnePaperLight.build({
            width: nocturneSpec.layout.sheet.width,
            height: nocturneSpec.layout.sheet.height,
            pixelRatio: nocturneSpec.pixelRatio,
            paper: nocturneSpec._paperObj,
            texture: tnTextureDepth
          });
        }
      }

      if (stageMod && !nocturnePullCord) {
        nocturnePullCord = stageMod.createPullCord(toggleNocturneLamp);
        host.appendChild(nocturnePullCord.el);
      }

      document.getElementById("kf-nocturne-demo-bar")?.remove();
      let nameplate = document.getElementById("kf-nocturne-nameplate");
      if (!nameplate) {
        nameplate = document.createElement("span");
        nameplate.id = "kf-nocturne-nameplate";
        const tSpan = document.createElement("span");
        tSpan.className = "kf-np-title";
        const sep = document.createElement("span");
        sep.className = "kf-np-sep";
        sep.textContent = "\xB7";
        const sSpan = document.createElement("span");
        sSpan.className = "kf-np-stats";
        nameplate.appendChild(tSpan);
        nameplate.appendChild(sep);
        nameplate.appendChild(sSpan);
        document.body.appendChild(nameplate);
      }
      updateNameplateStats();

      nocturneMachine = mod.createMachine(canvas, () => {
        nocturneReady = true;
        if (nocturneMachine) {
          nocturneDrawnMachine = "";
          nocturneMachine.render(nocturneState);
          syncHardwareControlsPosition();
          renderPaperAndGlow(performance.now(), true, true);
          syncTypeHeadPosition();
          scheduleNocturneFrame();
        }
      });
      nocturneMachine.build(nocturneSpec);
      document.body.classList.add("kf-nocturne-3d-active", "kf-nocturne-stage-active");

      if (typeof ResizeObserver !== "undefined" && host) {
        let lastObservedW = host.clientWidth;
        let lastObservedH = host.clientHeight;
        nocturneResizeObserver = new ResizeObserver(() => {
          if (!typewriterEnabled || !visualKeyboardEnabled) return;
          const dw = Math.abs(host.clientWidth - lastObservedW);
          const dh = Math.abs(host.clientHeight - lastObservedH);
          if (dw < 4 && dh < 4) return;
          lastObservedW = host.clientWidth;
          lastObservedH = host.clientHeight;
          scheduleStageResize();
        });
        nocturneResizeObserver.observe(host);
      }
      scheduleNocturneFrame();
      return nocturneMachine;
    } catch (err) {
      console.error("[KnowFlow] Nocturne 3D init failed:", err);
      return null;
    }
  };
  const ensureVisualKeyboard = () => {
    let kb = document.getElementById("kf-visual-keyboard");
    if (kb) return kb;
    kb = document.createElement("div");
    kb.id = "kf-visual-keyboard";
    kb.className = "is-hidden";
    const gearBtn = document.createElement("button");
    gearBtn.type = "button";
    gearBtn.className = "kf-vk-dial-hit kf-vk-settings";
    gearBtn.title = "\u6253\u5F00\u6253\u5B57\u673A\u5DE5\u4F5C\u53F0";
    gearBtn.setAttribute("aria-label", "\u6253\u5F00\u6253\u5B57\u673A\u5DE5\u4F5C\u53F0");
    gearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      nocturneState.dialAngle = (nocturneState.dialAngle || 0) + Math.PI / 4;
      if (nocturneMachine && nocturneReady) nocturneMachine.render(nocturneState);
      openTypewriterMenu(gearBtn);
    });
    kb.appendChild(gearBtn);
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "kf-vk-dial-hit kf-vk-close is-exit";
    closeBtn.title = "\u9000\u51FA\u6253\u5B57\u673A\u805A\u7126";
    closeBtn.setAttribute("aria-label", "\u9000\u51FA\u6253\u5B57\u673A\u805A\u7126");
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      nocturneState.exitPress = 1;
      if (nocturneMachine && nocturneReady) nocturneMachine.render(nocturneState);
      setTimeout(() => {
        nocturneState.exitPress = 0;
        document.getElementById("kf-tw-menu")?.remove();
        if (typewriterEnabled) {
          toggleTypewriter();
        } else {
          visualKeyboardEnabled = false;
          localStorage.setItem("kf_visual_keyboard", "0");
          syncVisualKeyboard();
        }
      }, 90);
    });
    kb.appendChild(closeBtn);
    document.body.appendChild(kb);
    return kb;
  };
  const measureCursorClientRect = () => {
    try {
      const view = app.workspace.getActiveViewOfType?.(obsidian.MarkdownView);
      const cm = view?.editor?.cm;
      if (cm && typeof cm.coordsAtPos === "function" && cm.state?.selection?.main) {
        const coords = cm.coordsAtPos(cm.state.selection.main.head);
        if (coords && Number.isFinite(coords.left) && coords.left > 0) {
          return coords;
        }
      }
    } catch {}
    const cursorEl =
      document.querySelector(".workspace-leaf.mod-active .cm-cursor-primary") ||
      document.querySelector(".workspace-leaf.mod-active .cm-cursor");
    if (cursorEl) {
      const r = cursorEl.getBoundingClientRect();
      if (r && r.left > 0) return r;
    }
    return null;
  };
  const syncTypeHeadPosition = () => {
    if (!nocturneMachine || !nocturneSpec) return;
    const host = nocturneHost || getNocturneHost();
    const hostRect = host?.getBoundingClientRect?.();
    const offsetLeft = hostRect ? hostRect.left : 0;
    const offsetTop = hostRect ? hostRect.top : 0;
    const minX = nocturneSpec.layout.platen.left + 32;
    const maxX = nocturneSpec.layout.platen.right - 32;
    const cRect = measureCursorClientRect();
    if (cRect) {
      const nextTarget = clampNumber(cRect.left - offsetLeft, minX, maxX);
      if (nextTarget < tnCarriage.position - 36) {
        tnReturning = true;
      }
      tnTargetX = nextTarget;
      nocturneState.targetHeadX = nextTarget;
      tnCursorSheet = {
        x: clampNumber(cRect.left - offsetLeft - nocturneSpec.layout.sheet.x, 0, nocturneSpec.layout.sheet.width),
        y: clampNumber(((cRect.top + (cRect.bottom ?? cRect.top + 18)) / 2) - offsetTop - nocturneSpec.layout.sheet.y, 0, nocturneSpec.layout.sheet.height)
      };
      scheduleNocturneFrame();
    }
  };
  const syncVisualKeyboard = () => {
    const show = typewriterEnabled && visualKeyboardEnabled;
    const kb = show ? ensureVisualKeyboard() : document.getElementById("kf-visual-keyboard");
    if (kb) kb.classList.toggle("is-hidden", !show);
    if (show) {
      ensureNocturne3D();
      syncTypeHeadPosition();
    } else {
      destroyNocturne3D();
    }
  };
  const toggleVisualKeyboard = () => {
    visualKeyboardEnabled = !visualKeyboardEnabled;
    localStorage.setItem("kf_visual_keyboard", visualKeyboardEnabled ? "1" : "0");
    if (visualKeyboardEnabled && !typewriterEnabled) {
      typewriterEnabled = true;
      localStorage.setItem("kf_typewriter_on", "1");
      centerActiveLine();
      syncActionStates();
    }
    syncVisualKeyboard();
    new obsidian.Notice(visualKeyboardEnabled ? "\u2328\uFE0F \u5DF2\u5F00\u542F 3D \u6253\u5B57\u673A\u805A\u7126\u821E\u53F0" : "\u5DF2\u9690\u85CF 3D \u6253\u5B57\u673A\u821E\u53F0");
  };
  const openTypewriterMenu = (anchorBtn) => {
    const existing = document.getElementById("kf-tw-menu");
    if (existing) {
      existing.remove();
      return;
    }
    const pop = document.createElement("div");
    pop.id = "kf-tw-menu";
    const addStudioSlider = (parent, labelText, min, max, step, val, formatFn, onChange) => {
      const wrap = document.createElement("div");
      wrap.className = "kf-studio-slider";
      const head = document.createElement("div");
      head.className = "kf-studio-slider-head";
      const l = document.createElement("span");
      l.className = "kf-studio-slider-label";
      l.textContent = labelText;
      l.title = labelText;
      const v = document.createElement("span");
      v.className = "kf-studio-slider-val";
      v.textContent = formatFn(val);
      head.appendChild(l);
      head.appendChild(v);
      const input = document.createElement("input");
      input.type = "range";
      input.className = "kf-studio-range";
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(val);
      input.addEventListener("input", () => {
        const next = Number(input.value);
        v.textContent = formatFn(next);
        onChange(next);
      });
      wrap.appendChild(head);
      wrap.appendChild(input);
      parent.appendChild(wrap);
    };
    const render = () => {
      pop.innerHTML = "";

      const header = document.createElement("div");
      header.className = "kf-studio-header";
      const headerText = document.createElement("div");
      headerText.className = "kf-studio-header-text";
      const eyebrow = document.createElement("div");
      eyebrow.className = "kf-studio-eyebrow";
      eyebrow.textContent = "\u5149\u5F71 \xB7 \u7EB8\u5F20 \xB7 \u6CB9\u58A8";
      const title = document.createElement("h2");
      title.className = "kf-studio-title";
      title.textContent = "\u6253\u5B57\u673A\u5DE5\u4F5C\u53F0";
      headerText.appendChild(eyebrow);
      headerText.appendChild(title);
      const closeMenuBtn = document.createElement("button");
      closeMenuBtn.type = "button";
      closeMenuBtn.className = "kf-studio-close-btn";
      closeMenuBtn.textContent = "\u2715";
      closeMenuBtn.title = "\u5173\u95ED\u8BBE\u7F6E\u9762\u677F";
      closeMenuBtn.setAttribute("aria-label", "\u5173\u95ED\u8BBE\u7F6E\u9762\u677F");
      closeMenuBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        pop.remove();
        document.removeEventListener("mousedown", closeOnOutside);
      });
      header.appendChild(headerText);
      header.appendChild(closeMenuBtn);
      pop.appendChild(header);

      // 1. 夜境与纸张
      const gTheme = document.createElement("div");
      gTheme.className = "kf-studio-group";
      const hTheme = document.createElement("h3");
      hTheme.className = "kf-studio-h3";
      hTheme.textContent = "\u591C\u5883\u4E0E\u7EB8\u5F20";
      gTheme.appendChild(hTheme);
      const subTheme = document.createElement("div");
      subTheme.className = "kf-studio-subhead";
      subTheme.textContent = "\u573A\u666F\u4E3B\u9898";
      gTheme.appendChild(subTheme);
      const thGrid = document.createElement("div");
      thGrid.className = "kf-studio-themes";
      [
        { id: "paper-and-ink", label: "\u7EB8\u58A8\u4E66\u623F", bg: "linear-gradient(135deg, #241a14 48%, #f4ecdb 52%)" },
        { id: "midnight-study", label: "\u5348\u591C\u706F\u4E0B", bg: "linear-gradient(135deg, #140f0b 48%, #ffb35c 52%)" },
        { id: "moonlit-poetry", label: "\u6708\u8272\u8BD7\u7B3A", bg: "linear-gradient(135deg, #0e0e1a 48%, #c9d4ff 52%)" }
      ].forEach((opt) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `kf-studio-theme-btn ${tnThemeId === opt.id ? "active" : ""}`;
        b.title = opt.label;
        const sw = document.createElement("span");
        sw.className = "kf-studio-swatch";
        sw.style.background = opt.bg;
        const txt = document.createElement("span");
        txt.textContent = opt.label;
        b.appendChild(sw);
        b.appendChild(txt);
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          tnThemeId = opt.id;
          localStorage.setItem("kf_tn_theme", opt.id);
          nocturneLastSize = "";
          rebuildNocturneStage();
          render();
        });
        thGrid.appendChild(b);
      });
      gTheme.appendChild(thGrid);
      const subPaper = document.createElement("div");
      subPaper.className = "kf-studio-subhead";
      subPaper.textContent = "\u7EB8\u5F20\u8D28\u611F";
      gTheme.appendChild(subPaper);
      const ppRow = document.createElement("div");
      ppRow.className = "kf-studio-grid-3";
      [
        { id: "cotton", label: "\u68C9\u7D6E\u7EAF\u7EB8" },
        { id: "laid", label: "\u76F4\u7EB9\u4E66\u7EB8" },
        { id: "linen", label: "\u4E9A\u9EBB\u7EB9\u7406" },
        { id: "onionskin", label: "\u8F7B\u8584\u534A\u900F" },
        { id: "parchment", label: "\u53E4\u5178\u7F8A\u76AE" },
        { id: "night", label: "\u6DF1\u591C\u6697\u7EB8" }
      ].forEach((opt) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `kf-typo-pill ${tnPaperId === opt.id ? "active" : ""}`;
        b.textContent = opt.label;
        b.title = opt.label;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          tnPaperId = opt.id;
          localStorage.setItem("kf_tn_paper", opt.id);
          nocturneLastSize = "";
          rebuildNocturneStage();
          render();
        });
        ppRow.appendChild(b);
      });
      gTheme.appendChild(ppRow);
      pop.appendChild(gTheme);

      // 2. 灯光与光影
      const gLamp = document.createElement("div");
      gLamp.className = "kf-studio-group";
      const hLamp = document.createElement("h3");
      hLamp.className = "kf-studio-h3";
      hLamp.textContent = "\u706F\u5149\u4E0E\u5149\u5F71";
      gLamp.appendChild(hLamp);
      const lsRow = document.createElement("div");
      lsRow.className = "kf-studio-grid-4";
      [
        { id: "theme", label: "\u968F\u4E3B\u9898" },
        { id: "carriage", label: "\u5B57\u8F66\u8FFD\u5149" },
        { id: "desk-lamp", label: "\u684C\u9762\u53F0\u706F" },
        { id: "moonlight", label: "\u6708\u5149\u7A97\u5F71" }
      ].forEach((opt) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `kf-typo-pill ${tnLightSource === opt.id ? "active" : ""}`;
        b.textContent = opt.label;
        b.title = opt.label;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          tnLightSource = opt.id;
          localStorage.setItem("kf_tn_light_source", opt.id);
          nocturneLastSize = "";
          rebuildNocturneStage();
          render();
        });
        lsRow.appendChild(b);
      });
      gLamp.appendChild(lsRow);
      const lampGrid = document.createElement("div");
      lampGrid.className = "kf-studio-grid-2";
      addStudioSlider(lampGrid, "\u706F\u5149\u4EAE\u5EA6", 20, 200, 5, Math.round(tnIntensity * 100), (x) => `${x}%`, (x) => {
        tnIntensity = x / 100;
        localStorage.setItem("kf_tn_intensity", String(tnIntensity));
        nocturneDrawnLight = "";
        renderPaperAndGlow(performance.now(), true, true);
        scheduleNocturneFrame();
      });
      addStudioSlider(lampGrid, "\u5149\u675F\u5F20\u89D2", 25, 140, 1, tnSpread, (x) => `${x}\xB0`, (x) => {
        tnSpread = x;
        localStorage.setItem("kf_tn_spread", String(x));
        nocturneDrawnLight = "";
        renderPaperAndGlow(performance.now(), true, true);
      });
      addStudioSlider(lampGrid, "\u7167\u660E\u7EB5\u6DF1", 40, 180, 5, Math.round(tnReach * 100), (x) => `${x}%`, (x) => {
        tnReach = x / 100;
        localStorage.setItem("kf_tn_reach", String(tnReach));
        nocturneDrawnLight = "";
        renderPaperAndGlow(performance.now(), true, true);
      });
      addStudioSlider(lampGrid, "\u8FB9\u7F18\u67D4\u5316", 0, 100, 5, Math.round(tnSoftness * 100), (x) => `${x}%`, (x) => {
        tnSoftness = x / 100;
        localStorage.setItem("kf_tn_softness", String(tnSoftness));
        nocturneDrawnLight = "";
        renderPaperAndGlow(performance.now(), true, true);
      });
      addStudioSlider(lampGrid, "\u5149\u675F\u5FAE\u5C18", 0, 100, 2, Math.round(tnDust * 100), (x) => `${x}%`, (x) => {
        tnDust = x / 100;
        tnParticlesOn = tnDust > 0;
        localStorage.setItem("kf_tn_dust", String(tnDust));
        localStorage.setItem("kf_tn_particles", tnParticlesOn ? "1" : "0");
        renderPaperAndGlow(performance.now(), false, true);
        scheduleNocturneFrame();
      });
      addStudioSlider(lampGrid, "\u80F6\u7247\u9897\u7C92", 0, 100, 2, Math.round(tnGrain * 100), (x) => `${x}%`, (x) => {
        tnGrain = x / 100;
        localStorage.setItem("kf_tn_grain", String(tnGrain));
        renderPaperAndGlow(performance.now(), true, false);
        scheduleNocturneFrame();
      });
      gLamp.appendChild(lampGrid);
      pop.appendChild(gLamp);

      // 3. 排版与墨迹
      const gPaper = document.createElement("div");
      gPaper.className = "kf-studio-group";
      const hPaper = document.createElement("h3");
      hPaper.className = "kf-studio-h3";
      hPaper.textContent = "\u6392\u7248\u4E0E\u58A8\u8FF9";
      gPaper.appendChild(hPaper);
      const paperGrid = document.createElement("div");
      paperGrid.className = "kf-studio-grid-2";
      addStudioSlider(paperGrid, "\u6B63\u6587\u5B57\u53F7", 12, 22, 1, tnTypeSize, (x) => `${x} \u50CF\u7D20`, (x) => {
        tnTypeSize = x;
        localStorage.setItem("kf_tn_type_size", String(x));
        document.body.style.setProperty("--kf-tn-font-size", `${x}px`);
      });
      addStudioSlider(paperGrid, "\u6BB5\u843D\u884C\u8DDD", 1.1, 2.0, 0.05, tnLineHeight, (x) => `${x.toFixed(2)} \u500D`, (x) => {
        tnLineHeight = x;
        localStorage.setItem("kf_tn_line_height", String(x));
        document.body.style.setProperty("--kf-tn-line-height", String(x));
      });
      addStudioSlider(paperGrid, "\u7EB8\u7EB9\u6DF1\u6D45", 0, 160, 5, Math.round(tnTextureDepth * 100), (x) => `${x}%`, (x) => {
        tnTextureDepth = x / 100;
        localStorage.setItem("kf_tn_texture", String(tnTextureDepth));
        if (nocturnePaperLight && nocturneSpec?._paperObj) {
          nocturnePaperLight.build({
            width: nocturneSpec.layout.sheet.width,
            height: nocturneSpec.layout.sheet.height,
            pixelRatio: nocturneSpec.pixelRatio,
            paper: nocturneSpec._paperObj,
            texture: tnTextureDepth
          });
          renderPaperAndGlow(performance.now(), true, false);
        }
      });
      addStudioSlider(paperGrid, "\u6CB9\u58A8\u538B\u75D5", 0, 100, 5, Math.round(tnImpression * 100), (x) => `${x}%`, (x) => {
        tnImpression = x / 100;
        localStorage.setItem("kf_tn_impression", String(tnImpression));
        document.body.style.setProperty("--kf-tn-impression-blur", `${(tnImpression * 0.45).toFixed(2)}px`);
        document.body.style.setProperty("--kf-tn-impression-alpha", `${(tnImpression * 0.32).toFixed(2)}`);
      });
      gPaper.appendChild(paperGrid);
      pop.appendChild(gPaper);

      // 4. 声效与功能开关
      const gSound = document.createElement("div");
      gSound.className = "kf-studio-group";
      const hSound = document.createElement("h3");
      hSound.className = "kf-studio-h3";
      hSound.textContent = "\u58F0\u6548\u4E0E\u529F\u80FD\u5F00\u5173";
      gSound.appendChild(hSound);
      const pRow = document.createElement("div");
      pRow.className = "kf-studio-grid-3";
      [
        { id: "nocturne", label: "\u6E05\u8106\u673A\u68B0" },
        { id: "changkong", label: "310 \u5B9E\u5F55" },
        { id: "soft", label: "\u6E29\u6DA6\u4F4E\u566A" }
      ].forEach((opt) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `kf-typo-pill ${twSoundProfile === opt.id ? "active" : ""}`;
        b.textContent = opt.label;
        b.title = opt.label;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          twSoundProfile = opt.id;
          localStorage.setItem("kf_tw_sound_profile", opt.id);
          playTypewriterSound("a", true);
          render();
        });
        pRow.appendChild(b);
      });
      gSound.appendChild(pRow);
      addStudioSlider(gSound, "\u6572\u51FB\u97F3\u91CF", 0, 150, 5, Math.round(twVolume * 100), (x) => `${x}%`, (x) => {
        twVolume = x / 100;
        localStorage.setItem("kf_tw_volume", String(twVolume));
      });
      const tRow = document.createElement("div");
      tRow.className = "kf-studio-grid-4";
      [
        {
          label: "\u805A\u5149\u706F",
          active: () => tnLampOn,
          onClick: () => toggleNocturneLamp()
        },
        {
          label: "\u6253\u5B57\u97F3\u6548",
          active: () => twSoundEnabled,
          onClick: () => {
            twSoundEnabled = !twSoundEnabled;
            localStorage.setItem("kf_tw_sound_on", twSoundEnabled ? "1" : "0");
            if (twSoundEnabled) playTypewriterSound("a", true);
          }
        },
        {
          label: "\u5149\u6807\u5C45\u4E2D",
          active: () => twCenterEnabled,
          onClick: () => {
            twCenterEnabled = !twCenterEnabled;
            localStorage.setItem("kf_tw_center_on", twCenterEnabled ? "1" : "0");
            if (twCenterEnabled) centerActiveLine();
          }
        },
        {
          label: "\u6309\u952E\u52A8\u753B",
          active: () => twAnimEnabled,
          onClick: () => {
            twAnimEnabled = !twAnimEnabled;
            localStorage.setItem("kf_tw_anim_on", twAnimEnabled ? "1" : "0");
          }
        }
      ].forEach((ext) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `kf-typo-pill ${ext.active() ? "active" : ""}`;
        b.textContent = ext.label;
        b.title = ext.label;
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          ext.onClick();
          render();
        });
        tRow.appendChild(b);
      });
      gSound.appendChild(tRow);
      const pBtns = document.createElement("div");
      pBtns.className = "kf-typo-actions";
      const testKey = document.createElement("button");
      testKey.type = "button";
      testKey.className = "kf-typo-mini-btn";
      testKey.textContent = "\u8BD5\u542C\u6309\u952E";
      testKey.addEventListener("click", (e) => {
        e.stopPropagation();
        playTypewriterSound("a", true);
      });
      const testRet = document.createElement("button");
      testRet.type = "button";
      testRet.className = "kf-typo-mini-btn";
      testRet.textContent = "\u8BD5\u542C\u56DE\u8F66\u94C3";
      testRet.addEventListener("click", (e) => {
        e.stopPropagation();
        playTypewriterSound("Enter", true);
      });
      pBtns.appendChild(testKey);
      pBtns.appendChild(testRet);
      gSound.appendChild(pBtns);
      pop.appendChild(gSound);
    };
    const closeOnOutside = (ev) => {
      if (!pop.contains(ev.target) && ev.target !== anchorBtn) {
        pop.remove();
        document.removeEventListener("mousedown", closeOnOutside);
      }
    };
    render();
    document.body.appendChild(pop);
    const popRect = pop.getBoundingClientRect();
    const popW = popRect.width || 440;
    const popH = popRect.height || 520;
    const r = anchorBtn?.getBoundingClientRect?.();
    if (r) {
      const left = Math.min(window.innerWidth - popW - 12, Math.max(12, r.right - popW));
      const top = Math.min(window.innerHeight - popH - 12, Math.max(12, r.top - popH - 10));
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    } else {
      pop.style.right = "16px";
      pop.style.bottom = "24px";
    }
    setTimeout(() => document.addEventListener("mousedown", closeOnOutside), 0);
  };
  const throwTypeBar = (force = 1) => {
    tnStrike = { position: tnStrike.position, velocity: 30 * STRIKE_TRAVEL * force };
    tnVibrator = { position: tnVibrator.position, velocity: 16 * VIBRATOR_LIFT * force };
    tnSpool += 0.07 * force;
  };
  const animateVisualKey = (code, key) => {
    if (!typewriterEnabled || !visualKeyboardEnabled || !twAnimEnabled) return;
    ensureNocturne3D();
    const normCode = code === "NumpadEnter" ? "Enter" : code;
    const isRet = key === "Enter" || normCode === "Enter";
    if (isRet) {
      tnPlatenTarget += LINE_FEED_DEGREES;
      tnReturning = true;
      if (nocturneSpec) tnTargetX = nocturneSpec.grid.left + 8;
    } else if (key === "ArrowUp" || key === "ArrowDown") {
      tnPlatenTarget += key === "ArrowUp" ? -LINE_FEED_DEGREES * 0.5 : LINE_FEED_DEGREES * 0.5;
    } else if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Backspace" && key !== "Process") {
      throwTypeBar(1);
    } else if (key === "Backspace") {
      tnSpool = Math.max(0, tnSpool - 0.03);
    }
    scheduleNocturneFrame();
    setTimeout(syncTypeHeadPosition, 16);
    setTimeout(syncTypeHeadPosition, 48);
  };
  const releaseVisualKey = () => {
    syncTypeHeadPosition();
  };
  plugin.registerDomEvent(window, "resize", () => {
    if (nocturneMachine && typewriterEnabled && visualKeyboardEnabled) {
      rebuildNocturneStage();
    }
  });
  plugin.registerDomEvent(document, "fullscreenchange", () => {
    if (nocturneMachine && typewriterEnabled && visualKeyboardEnabled) {
      nocturneLastSize = "";
      setTimeout(rebuildNocturneStage, 80);
    }
  });
  plugin.register(() => {
    destroyNocturne3D();
    document.getElementById("kf-visual-keyboard")?.remove();
    document.getElementById("kf-tw-menu")?.remove();
  });
  const centerActiveLine = () => {
    if (!typewriterEnabled || !twCenterEnabled) return;
    const activeLine = document.querySelector(".workspace-leaf.mod-active .cm-line.cm-active");
    if (activeLine && typeof activeLine.scrollIntoView === "function") {
      activeLine.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  };
  plugin.registerDomEvent(document, "mousedown", (e) => {
    if (!typewriterEnabled || !visualKeyboardEnabled) return;
    const host = nocturneHost || getNocturneHost();
    if (!host || !host.contains(e.target)) return;
    if (e.target.closest("#kf-nocturne-pull-cord, #kf-visual-keyboard, #kf-tw-menu, .view-header, .workspace-tab-header-container, .cm-content")) return;
    const view = app.workspace.getActiveViewOfType?.(obsidian.MarkdownView);
    if (view?.editor && typeof view.editor.focus === "function") {
      setTimeout(() => {
        view.editor.focus();
        syncTypeHeadPosition();
      }, 0);
    }
  });
  plugin.registerDomEvent(document, "keydown", (e) => {
    const zenSimpleTypewriter = document.body.classList.contains("metion-zen-mode")
      && (plugin.settings.zenSimpleTypewriterSound ?? true)
      && twSoundEnabled;
    if (!typewriterEnabled && !zenSimpleTypewriter) return;
    if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta" || e.key === "CapsLock") return;
    if (typewriterEnabled && visualKeyboardEnabled) {
      animateVisualKey(e.code, e.key);
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    playTypewriterSound(e.key);
  });
  plugin.registerDomEvent(document, "compositionupdate", () => {
    if (!typewriterEnabled || !visualKeyboardEnabled || !twAnimEnabled) return;
    throwTypeBar(0.8);
    scheduleNocturneFrame();
    setTimeout(syncTypeHeadPosition, 20);
  });
  plugin.registerDomEvent(document, "compositionend", () => {
    if (!typewriterEnabled || !visualKeyboardEnabled || !twAnimEnabled) return;
    throwTypeBar(1.35);
    scheduleNocturneFrame();
    setTimeout(syncTypeHeadPosition, 20);
    setTimeout(syncTypeHeadPosition, 55);
  });
  plugin.registerDomEvent(document, "keyup", (e) => {
    releaseVisualKey(e.code);
    centerActiveLine();
  });
  plugin.registerDomEvent(document, "mouseup", () => {
    centerActiveLine();
    syncTypeHeadPosition();
  });
  plugin.registerDomEvent(document, "selectionchange", () => {
    if (typewriterEnabled && visualKeyboardEnabled) {
      syncTypeHeadPosition();
    }
  });
  plugin.registerEvent(app.workspace.on("editor-change", () => {
    if (typewriterEnabled && visualKeyboardEnabled) {
      setTimeout(syncTypeHeadPosition, 16);
      scheduleNameplateUpdate();
    }
  }));
  plugin.addCommand({
    id: "knowflow-toggle-visual-keyboard",
    name: "\u2328\uFE0F \u5F00\u5173\u89C6\u89C9\u6253\u5B57\u673A\u952E\u76D8",
    callback: toggleVisualKeyboard
  });
  plugin.addCommand({
    id: "knowflow-toggle-poem-mode",
    name: "\u{1F4DD} \u5207\u6362\u5199\u8BD7\u5C45\u4E2D\u6A21\u5F0F",
    callback: togglePoem
  });
  plugin.addCommand({
    id: "knowflow-toggle-zen-mode",
    name: "\u{1F9D8} \u5207\u6362\u7985\u6A21\u5F0F (Zen Mode)",
    callback: toggleZen
  });
  plugin.addCommand({
    id: "knowflow-toggle-focus-mode",
    name: "\u{1F3AF} \u5207\u6362\u805A\u7126\u6A21\u5F0F (Focus Mode)",
    callback: toggleFocus
  });
  plugin.addCommand({
    id: "knowflow-toggle-typewriter-mode",
    name: "\u2328\uFE0F \u5207\u6362\u6253\u5B57\u673A\u6A21\u5F0F (Typewriter Mode)",
    callback: toggleTypewriter
  });
  plugin.addCommand({
    id: "knowflow-toggle-indent-2em",
    name: "\u{1F4D0} \u5207\u6362\u6BB5\u843D\u9996\u884C\u7F29\u8FDB (2em)",
    callback: () => {
      const active = document.body.classList.toggle("metion-indent-2em");
      new obsidian.Notice(active ? "\u{1F4D0} \u5DF2\u5F00\u542F\u6BB5\u843D 2em \u7F29\u8FDB" : "\u5DF2\u5173\u95ED\u6BB5\u843D 2em \u7F29\u8FDB");
    }
  });
}
