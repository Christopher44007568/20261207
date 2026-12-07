// The central preview stage: three sections (buttons / links / composites)
// populated with the catalog's REAL controls. Outline variables are applied
// per section so a color edit can preview exactly one target partition.
import { SECTIONS, MODES } from "./theme-model.js";
import { evaluateVisibility } from "./color.js";
import { buildControl } from "./controls.js";
import { applySectionOutline, measureTargetRing, focusTarget } from "./metrics-dom.js";
import { el, clear } from "./dom.js";

export function createStage(catalog) {
  const registry = new Map();
  const sectionEls = new Map();
  const metricEls = new Map();
  const sourceEls = new Map();
  const occluderEls = new Map();
  let stageRoot = null;
  let activeMode = "light";
  let occluderEnabled = false;

  function mount(container) {
    stageRoot = el("div", { class: "stage", "data-testid": "stage", "data-mode": activeMode });
    const sectionsWrap = el("div", { class: "stage-sections" });
    for (const section of SECTIONS) {
      const targets = catalog.targets.filter((t) => t.section === section.id);
      const sectionEl = el("section", {
        class: "preview-section fo-ring-host",
        "data-preview-section": section.id,
        "data-ring-scope": section.id,
        "data-testid": `section-${section.id}`,
        "data-applied-source": "v1",
      });
      const sourceBadge = el("span", { class: "section-source", "data-section-source": section.id, "data-testid": `section-source-${section.id}`, text: "v1" });
      const metric = el("span", { class: "section-metrics", "data-section-metrics": section.id, "data-testid": `section-metrics-${section.id}` });
      const head = el("header", { class: "section-head" }, [
        el("h3", { text: section.label }),
        el("span", { class: "section-hint", text: section.hint || "" }),
        el("span", { class: "section-head-right" }, [sourceBadge, metric]),
      ]);
      const row = el("div", { class: "control-row", "data-control-row": section.id });
      for (const target of targets) {
        const built = buildControl(target);
        row.appendChild(built.root);
        const ringEl = built.ringEl || built.focusEl;
        registry.set(target.id, { target, root: built.root, focusEl: built.focusEl, ringEl });
      }
      const fixture = el("div", { class: "occlusion-fixture", "data-testid": `occlusion-fixture-${section.id}`, hidden: true }, [
        el("span", { class: "occluder-chip", "data-testid": `occluder-${section.id}`, "aria-hidden": "true", text: "悬浮提示条 · 遮挡探针" }),
      ]);
      sectionEl.append(head, row, fixture);
      sectionsWrap.appendChild(sectionEl);
      sectionEls.set(section.id, sectionEl);
      metricEls.set(section.id, metric);
      sourceEls.set(section.id, sourceBadge);
      occluderEls.set(section.id, fixture.querySelector(`[data-testid="occluder-${section.id}"]`));
    }
    stageRoot.appendChild(sectionsWrap);
    container.appendChild(stageRoot);
    return stageRoot;
  }

  function setMode(modeId) {
    activeMode = modeId;
    if (stageRoot) stageRoot.dataset.mode = modeId;
  }

  // Live-patch exactly one section. This is the only path used by token
  // input events, which is why color edits stay inside the target partition.
  function applySpecToSection(sectionId, spec, sourceLabel) {
    const sectionEl = sectionEls.get(sectionId);
    if (!sectionEl) return;
    applySectionOutline(sectionEl, { ...spec, sourceVersion: sourceLabel });
    sectionEl.dataset.appliedSource = sourceLabel;
    const badge = sourceEls.get(sectionId);
    if (badge) badge.textContent = sourceLabel;
    refreshSectionMetric(sectionId, spec);
  }

  function refreshSectionMetric(sectionId, spec) {
    const metric = metricEls.get(sectionId);
    if (!metric) return;
    const palette = MODES.find((m) => m.id === activeMode) || MODES[0];
    const vis = evaluateVisibility(spec.color, palette.surface, "", spec.width);
    metric.textContent = `对比 ${vis.ratioSurface.toFixed(2)}:1 · ${vis.level} · 可见 ${vis.score}`;
    metric.dataset.level = vis.level;
    metric.classList.toggle("is-pass", vis.pass);
  }

  // Global sync after save/import/mode switch: every partition gets the
  // same source version and the comparison stays consistent.
  function syncAll(specByMode, sourceLabel) {
    for (const section of SECTIONS) {
      const spec = specByMode[activeMode] || specByMode.light;
      applySpecToSection(section.id, spec, sourceLabel);
    }
  }

  function setOccluder(enabled) {
    occluderEnabled = enabled;
    for (const [sectionId, fixture] of occluderEls) {
      const fixtureWrap = fixture.parentElement;
      if (fixtureWrap) fixtureWrap.hidden = !enabled;
    }
  }

  function entry(id) { return registry.get(id); }

  function focus(id) {
    const e = registry.get(id);
    return e ? focusTarget(e.focusEl) : false;
  }

  function measure(id) {
    const e = registry.get(id);
    if (!e) return null;
    const sectionId = e.target.section;
    const clipEl = sectionEls.get(sectionId)?.querySelector(".control-row") || null;
    const occluderEl = occluderEnabled ? occluderEls.get(sectionId) : null;
    return measureTargetRing(e.ringEl, { clipEl: null, occluderEl });
  }

  function targetOptions(selectedId) {
    return catalog.targets.filter((t) => t.focusable !== false).map((t) =>
      el("option", { value: t.id, selected: t.id === selectedId ? "selected" : undefined }, [`${SECTIONS.find((s) => s.id === t.section)?.label || t.section} / ${t.label}（${t.coordinate}）`]));
  }

  return { mount, setMode, applySpecToSection, refreshSectionMetric, syncAll, setOccluder, entry, focus, measure, targetOptions, registry, sectionEls };
}
