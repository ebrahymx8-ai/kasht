import {
  getVehicleInteriorId,
  getVehiclePaintId,
  getVehiclePlateConfig,
  getVehicleRimId,
  savePlayerProgress,
  validateProgress,
  type GarageUpgrades,
  type PlayerProgress,
} from '../lib/progression.ts';
import { createSaudiPlateCanvas } from '../lib/saudiPlate.ts';
import {
  getCachedVehicleThumbnail,
  requestVehicleThumbnail,
} from '../lib/vehicleThumbnails.ts';
import {
  getEffectiveCargoCapacity,
  getInteriorSwatch,
  getPaintSwatch,
  getRimSwatch,
  getVehicleSpec,
  hasVehicleWinch,
  sanitizeSaudiPlate,
  VEHICLE_CATALOG,
  VEHICLE_INTERIOR_SWATCHES,
  VEHICLE_PAINT_SWATCHES,
  VEHICLE_RIM_SWATCHES,
  type InteriorColorId,
  type PaintColorId,
  type RimColorId,
  type SaudiPlateConfig,
  type VehicleId,
} from '../lib/vehicles.ts';

export interface GarageCallbacks {
  onVehicleSelected(id: VehicleId): void;
  onPaintChanged(vehicleId: VehicleId, paintId: PaintColorId): void;
  onInteriorChanged(vehicleId: VehicleId, interiorId: InteriorColorId): void;
  onRimChanged(vehicleId: VehicleId, rimId: RimColorId): void;
  onPlateChanged(vehicleId: VehicleId, plate: SaudiPlateConfig): void;
  onUpgradesChanged(): void;
}

interface UpgradeDef {
  key: keyof Omit<GarageUpgrades, 'diffLockUnlocked'>;
  nameAr: string;
  descAr: string;
  costs: [number, number, number];
}

const UPGRADE_DEFS: UpgradeDef[] = [
  {
    key: 'engineLevel',
    nameAr: 'قوة المحرك',
    descAr: '+8% عزم دفع إضافي لكل مستوى لتسلق الطعوس وسحب السيارات',
    costs: [250, 450, 750],
  },
  {
    key: 'tiresLevel',
    nameAr: 'كفرات رملية مطورة',
    descAr: 'تماسك وطفو أفضل على الرمل الناعم ومقاومة أعلى للتغريز',
    costs: [200, 400, 650],
  },
  {
    key: 'suspensionLevel',
    nameAr: 'نظام تعليق صحراوي',
    descAr: 'خلوص أرضي أعلى ومدى تعليق أوسع على الكثبان',
    costs: [200, 400, 650],
  },
  {
    key: 'winchLevel',
    nameAr: 'واير سحب ثقيل',
    descAr: 'قوة سحب أعلى لإنقاذ السيارات المغرزة بسرعة أكبر',
    costs: [200, 350, 550],
  },
];

const DIFFLOCK_UNLOCK_COST = 250;

/** Lightweight fallback SVG silhouette shown while 3D thumbnail renders or if a GLB fails */
const FALLBACK_SUV_SVG = `
  <svg class="garage-thumb-fallback" viewBox="0 0 180 80" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M22 52L28 36L52 34L68 18H132L146 34L160 39L162 52H22Z" fill="rgba(240,180,84,0.22)" stroke="rgba(240,180,84,0.6)" stroke-width="2.2" stroke-linejoin="round"/>
    <circle cx="52" cy="56" r="12" fill="#1d1b18" stroke="rgba(240,180,84,0.65)" stroke-width="2.5"/>
    <circle cx="134" cy="56" r="12" fill="#1d1b18" stroke="rgba(240,180,84,0.65)" stroke-width="2.5"/>
  </svg>
`;

export class GarageController {
  private readonly modalEl: HTMLElement;
  private readonly cashEl: HTMLElement;
  private readonly rescuesEl: HTMLElement;
  private readonly vehiclesGridEl: HTMLElement;
  private readonly upgradesGridEl: HTMLElement;
  private readonly closeBtnEl: HTMLButtonElement;
  private readonly tabVehiclesBtn: HTMLButtonElement;
  private readonly tabUpgradesBtn: HTMLButtonElement;

  private readonly progress: PlayerProgress;
  private readonly callbacks: GarageCallbacks;
  private isOpenState = false;
  private activeTab: 'vehicles' | 'upgrades' = 'vehicles';
  private renderVersion = 0;

  constructor(progress: PlayerProgress, callbacks: GarageCallbacks) {
    this.progress = validateProgress(progress);
    this.callbacks = callbacks;

    this.modalEl = document.getElementById('garage-modal')!;
    this.cashEl = document.getElementById('garage-cash')!;
    this.rescuesEl = document.getElementById('garage-rescues')!;
    this.vehiclesGridEl = document.getElementById('garage-vehicles-grid')!;
    this.upgradesGridEl = document.getElementById('garage-upgrades-grid')!;
    this.closeBtnEl = document.getElementById('btn-garage-close') as HTMLButtonElement;
    this.tabVehiclesBtn = document.getElementById('tab-garage-vehicles') as HTMLButtonElement;
    this.tabUpgradesBtn = document.getElementById('tab-garage-upgrades') as HTMLButtonElement;

    // Ensure initial closed DOM state matches isOpenState
    this.modalEl.hidden = true;
    this.modalEl.setAttribute('aria-hidden', 'true');

    // Event delegation on modal backdrop handles close button clicks, backdrop clicks, and tabs reliably
    this.modalEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Clicking outside the garage panel (on backdrop) closes the modal
      if (target === this.modalEl) {
        e.stopPropagation();
        this.close();
        return;
      }

      // Delegated close button handler (never detaches across renders or tab switches)
      if (target.closest('#btn-garage-close')) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
        return;
      }

      if (target.closest('#tab-garage-vehicles')) {
        this.activeTab = 'vehicles';
        this.render();
        return;
      }

      if (target.closest('#tab-garage-upgrades')) {
        this.activeTab = 'upgrades';
        this.render();
      }
    });

    // Reliable Escape key close regardless of focused element
    window.addEventListener('keydown', (e) => {
      if (this.isOpenState && e.code === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
  }

  public isOpen(): boolean {
    return this.isOpenState;
  }

  public toggle(): boolean {
    if (this.isOpenState) {
      this.close();
      return false;
    }
    this.open();
    return true;
  }

  public open(): void {
    this.isOpenState = true;
    this.modalEl.hidden = false;
    this.modalEl.setAttribute('aria-hidden', 'false');
    this.modalEl.classList.remove('hidden');
    this.render();
  }

  public close(): void {
    this.isOpenState = false;
    this.modalEl.classList.add('hidden');
    this.modalEl.hidden = true;
    this.modalEl.setAttribute('aria-hidden', 'true');
    this.closeBtnEl.blur();
  }

  public render(): void {
    try {
      validateProgress(this.progress);
      this.renderVersion++;

      this.cashEl.textContent = `${this.progress.cashSar} ريال`;
      this.rescuesEl.textContent = `${this.progress.rescueCount}`;
      this.tabVehiclesBtn.textContent = `المركبات (${VEHICLE_CATALOG.length})`;

      const showVehicles = this.activeTab === 'vehicles';
      this.tabVehiclesBtn.classList.toggle('active', showVehicles);
      this.tabUpgradesBtn.classList.toggle('active', !showVehicles);
      this.vehiclesGridEl.classList.toggle('hidden', !showVehicles);
      this.upgradesGridEl.classList.toggle('hidden', showVehicles);

      if (showVehicles) {
        this.renderVehicles(this.renderVersion);
      } else {
        this.renderUpgrades(this.renderVersion);
      }
    } catch (err) {
      console.warn('[desert-offroad] Garage render failed safely:', err);
    }
  }

  private renderVehicles(version: number): void {
    this.vehiclesGridEl.innerHTML = '';

    for (const spec of VEHICLE_CATALOG) {
      try {
        const isFree = spec.unlocked || spec.priceSar <= 0;
        const owned = isFree || this.progress.ownedVehicles.includes(spec.id);
        const active = this.progress.activeVehicleId === spec.id;
        const canAfford = isFree || this.progress.cashSar >= spec.priceSar;
        const hasDiff = spec.hasFactoryDiffLock || this.progress.upgrades.diffLockUnlocked;
        const hasWinch = hasVehicleWinch(spec, this.progress.upgrades);

        const card = document.createElement('div');
        card.className = `garage-card${active ? ' is-active' : ''}`;

        // Top 3D preview thumbnail container (cached data URL or smooth loading skeleton + fallback SVG)
        const thumbWrap = document.createElement('div');
        thumbWrap.className = 'garage-thumb';
        const thumbOpts = {
          paintHex: getPaintSwatch(getVehiclePaintId(this.progress, spec.id)).hex,
          interiorHex: getInteriorSwatch(getVehicleInteriorId(this.progress, spec.id)).hex,
          rim: getRimSwatch(getVehicleRimId(this.progress, spec.id)),
          plate: getVehiclePlateConfig(this.progress, spec.id),
          ownedVehicleIds: this.progress.ownedVehicles,
        };
        const cachedUrl = getCachedVehicleThumbnail(spec.id, thumbOpts);

        if (cachedUrl) {
          const img = document.createElement('img');
          img.src = cachedUrl;
          img.alt = spec.nameAr;
          img.className = 'garage-thumb-img';
          thumbWrap.appendChild(img);
        } else {
          thumbWrap.classList.add('is-loading');
          thumbWrap.innerHTML = `${FALLBACK_SUV_SVG}<span class="garage-thumb-status">جاري تجهيز المعاينة...</span>`;

          void requestVehicleThumbnail(spec, thumbOpts)
            .then((dataUrl) => {
              if (version !== this.renderVersion) return;
              thumbWrap.classList.remove('is-loading');
              if (dataUrl) {
                thumbWrap.innerHTML = '';
                const img = document.createElement('img');
                img.src = dataUrl;
                img.alt = spec.nameAr;
                img.className = 'garage-thumb-img';
                thumbWrap.appendChild(img);
              } else {
                const statusEl = thumbWrap.querySelector('.garage-thumb-status');
                if (statusEl) statusEl.textContent = spec.engineLabel;
              }
            })
            .catch((err) => {
              console.warn(`[desert-offroad] Preview failed for ${spec.modelPath}:`, err);
              if (version !== this.renderVersion) return;
              thumbWrap.classList.remove('is-loading');
              const statusEl = thumbWrap.querySelector('.garage-thumb-status');
              if (statusEl) statusEl.textContent = spec.engineLabel;
            });
        }
        card.appendChild(thumbWrap);

        const bodyHtml = document.createElement('div');
        bodyHtml.className = 'garage-card-body';
        bodyHtml.innerHTML = `
          <div class="garage-card-head">
            <div>
              <div class="garage-car-name">${spec.nameAr}</div>
              <div class="garage-car-tier">${spec.tierAr}</div>
            </div>
            <span class="garage-engine-tag" dir="ltr">${spec.engineLabel}</span>
          </div>
          <p class="garage-car-desc">${spec.descriptionAr}</p>
          <div class="garage-badges">
            <span class="garage-pill ${hasDiff ? 'pill-ok' : 'pill-lock'}">
              ${hasDiff ? 'قفل دفرنس متاح' : 'تنسيم فقط (بدون دفرنس)'}
            </span>
            <span class="garage-pill ${hasWinch ? 'pill-ok' : 'pill-lock'}">
              ${hasWinch ? 'ونش سحب جاهز' : 'بدون ونش سحب'}
            </span>
            <span class="garage-pill pill-ok">
              سعة الشنطة: ${getEffectiveCargoCapacity(spec, this.progress.upgrades)}
            </span>
            <span class="garage-pill pill-ok">
              ${isFree ? 'مجاني · 0 ريال' : `${spec.priceSar} ريال`}
            </span>
          </div>
          <div class="garage-stats">
            <div class="garage-stat-row">
              <span>العزم</span>
              <div class="hud-bar-track"><div class="hud-bar-fill rpm-fill" style="width:${spec.stats.power}%"></div></div>
            </div>
            <div class="garage-stat-row">
              <span>الرمال</span>
              <div class="hud-bar-track"><div class="hud-bar-fill psi-fill" style="width:${spec.stats.sandGrip}%"></div></div>
            </div>
            <div class="garage-stat-row">
              <span>الارتفاع</span>
              <div class="hud-bar-track"><div class="hud-bar-fill tow-fill" style="width:${spec.stats.clearance}%"></div></div>
            </div>
          </div>
        `;
        card.appendChild(bodyHtml);

        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        actionBtn.className = 'garage-action-btn';

        if (active) {
          actionBtn.textContent = 'المركبة الحالية';
          actionBtn.disabled = true;
          actionBtn.classList.add('btn-equipped');
        } else if (owned) {
          actionBtn.textContent = isFree ? 'اختيار المركبة (مجاني)' : 'اختيار المركبة';
          actionBtn.classList.add('btn-select');
          actionBtn.addEventListener('click', () => {
            try {
              if (!this.progress.ownedVehicles.includes(spec.id)) {
                this.progress.ownedVehicles.push(spec.id);
              }
              this.progress.activeVehicleId = spec.id;
              savePlayerProgress(this.progress);
              this.callbacks.onVehicleSelected(spec.id);
              this.render();
            } catch (err) {
              console.warn(`[desert-offroad] Failed to switch to ${spec.modelPath}:`, err);
            }
          });
        } else {
          actionBtn.textContent = `شراء · ${spec.priceSar} ريال`;
          actionBtn.disabled = !canAfford;
          actionBtn.classList.add('btn-buy');
          actionBtn.addEventListener('click', () => {
            try {
              if (this.progress.cashSar < spec.priceSar) return;
              this.progress.cashSar -= spec.priceSar;
              if (!this.progress.ownedVehicles.includes(spec.id)) {
                this.progress.ownedVehicles.push(spec.id);
              }
              this.progress.activeVehicleId = spec.id;
              savePlayerProgress(this.progress);
              this.callbacks.onVehicleSelected(spec.id);
              this.render();
            } catch (err) {
              console.warn(`[desert-offroad] Failed to purchase ${spec.modelPath}:`, err);
            }
          });
        }

        card.appendChild(actionBtn);
        this.vehiclesGridEl.appendChild(card);
      } catch (err) {
        console.warn(`[desert-offroad] Skipped corrupted vehicle card for ${spec.id}:`, err);
      }
    }
  }

  private renderUpgrades(version: number): void {
    this.upgradesGridEl.innerHTML = '';

    try {
      // 0. Exterior Paint + Interior Upholstery + Rim Colors + Saudi License Plate Customization
      const activeSpec = getVehicleSpec(this.progress.activeVehicleId);
      const currentPaintId = getVehiclePaintId(this.progress, activeSpec.id);
      const currentSwatch = getPaintSwatch(currentPaintId);
      const currentInteriorId = getVehicleInteriorId(this.progress, activeSpec.id);
      const currentInteriorSwatch = getInteriorSwatch(currentInteriorId);
      const currentRimId = getVehicleRimId(this.progress, activeSpec.id);
      const currentRimSwatch = getRimSwatch(currentRimId);
      const currentPlate = getVehiclePlateConfig(this.progress, activeSpec.id);

      const customCard = document.createElement('div');
      customCard.className = 'garage-card garage-paint-card';

      const customPreview = document.createElement('div');
      customPreview.className = 'garage-thumb garage-paint-thumb';

      const loadCustomPreview = (
        paintHex: string,
        interiorHex: string,
        plate: SaudiPlateConfig,
      ): void => {
        const opts = {
          paintHex,
          interiorHex,
          rim: currentRimSwatch,
          plate,
          ownedVehicleIds: this.progress.ownedVehicles,
        };
        const cachedThumb = getCachedVehicleThumbnail(activeSpec.id, opts);
        if (cachedThumb) {
          customPreview.classList.remove('is-loading');
          customPreview.innerHTML = '';
          const img = document.createElement('img');
          img.src = cachedThumb;
          img.alt = activeSpec.nameAr;
          img.className = 'garage-thumb-img';
          customPreview.appendChild(img);
          return;
        }
        customPreview.classList.add('is-loading');
        if (!customPreview.querySelector('img')) {
          customPreview.innerHTML = `${FALLBACK_SUV_SVG}<span class="garage-thumb-status">معاينة التخصيص...</span>`;
        }
        void requestVehicleThumbnail(activeSpec, opts)
          .then((dataUrl) => {
            if (version !== this.renderVersion) return;
            customPreview.classList.remove('is-loading');
            if (dataUrl) {
              customPreview.innerHTML = '';
              const img = document.createElement('img');
              img.src = dataUrl;
              img.alt = activeSpec.nameAr;
              img.className = 'garage-thumb-img';
              customPreview.appendChild(img);
            }
          })
          .catch(() => {
            if (version === this.renderVersion) customPreview.classList.remove('is-loading');
          });
      };

      loadCustomPreview(currentSwatch.hex, currentInteriorSwatch.hex, currentPlate);

      const customContent = document.createElement('div');
      customContent.className = 'garage-paint-content';
      customContent.innerHTML = `
        <div class="garage-card-head">
          <div>
            <div class="garage-car-name">تخصيص المظهر · ${activeSpec.nameAr}</div>
            <div class="garage-car-tier">الطلاء الخارجي (مع حفظ الكروم) · ألوان الداخلية · اللوحة السعودية</div>
          </div>
          <span class="garage-engine-tag">${currentSwatch.nameAr} / ${currentInteriorSwatch.nameAr}</span>
        </div>
      `;

      // 0a. Exterior Paint Swatches
      const extLabel = document.createElement('div');
      extLabel.className = 'custom-section-label';
      extLabel.textContent = 'لون الطلاء الخارجي (الكروم والشبك والمرايا والزجاج محمية):';
      customContent.appendChild(extLabel);

      const extRow = document.createElement('div');
      extRow.className = 'paint-swatch-row';
      for (const swatch of VEHICLE_PAINT_SWATCHES) {
        const isSelected = swatch.id === currentPaintId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `paint-swatch-btn${isSelected ? ' is-selected' : ''}`;
        btn.setAttribute('aria-pressed', String(isSelected));
        btn.innerHTML = `
          <span class="paint-swatch-dot" style="background:${swatch.hex}"></span>
          <span class="paint-swatch-name">${swatch.nameAr}</span>
        `;
        btn.addEventListener('click', () => {
          this.progress.vehiclePaints[activeSpec.id] = swatch.id;
          savePlayerProgress(this.progress);
          this.callbacks.onPaintChanged(activeSpec.id, swatch.id);
          this.render();
        });
        extRow.appendChild(btn);
      }
      customContent.appendChild(extRow);

      // 0b. Interior Upholstery Swatches (أبيض / أحمر / أسود / أزرق غامق)
      const intLabel = document.createElement('div');
      intLabel.className = 'custom-section-label';
      intLabel.textContent = 'لون الداخلية (المقاعد والأبواب · سقف داخلي غامق متناسق):';
      customContent.appendChild(intLabel);

      const intRow = document.createElement('div');
      intRow.className = 'paint-swatch-row';
      for (const swatch of VEHICLE_INTERIOR_SWATCHES) {
        const isSelected = swatch.id === currentInteriorId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `paint-swatch-btn${isSelected ? ' is-selected' : ''}`;
        btn.setAttribute('aria-pressed', String(isSelected));
        btn.innerHTML = `
          <span class="paint-swatch-dot" style="background:${swatch.hex}"></span>
          <span class="paint-swatch-name">${swatch.nameAr}</span>
        `;
        btn.addEventListener('click', () => {
          this.progress.vehicleInteriors[activeSpec.id] = swatch.id;
          savePlayerProgress(this.progress);
          this.callbacks.onInteriorChanged(activeSpec.id, swatch.id);
          this.render();
        });
        intRow.appendChild(btn);
      }
      customContent.appendChild(intRow);

      // 0b2. Rim Finish Swatches (فضي/كروم / أسود / رمادي غامق / برونزي)
      const rimLabel = document.createElement('div');
      rimLabel.className = 'custom-section-label';
      rimLabel.textContent = 'لون الجنوط (الكفرات والجنوط مقفلة معاً):';
      customContent.appendChild(rimLabel);

      const rimRow = document.createElement('div');
      rimRow.className = 'paint-swatch-row';
      for (const swatch of VEHICLE_RIM_SWATCHES) {
        const isSelected = swatch.id === currentRimId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `paint-swatch-btn${isSelected ? ' is-selected' : ''}`;
        btn.setAttribute('aria-pressed', String(isSelected));
        btn.innerHTML = `
          <span class="paint-swatch-dot" style="background:${swatch.hex}"></span>
          <span class="paint-swatch-name">${swatch.nameAr}</span>
        `;
        btn.addEventListener('click', () => {
          this.progress.vehicleRims[activeSpec.id] = swatch.id;
          savePlayerProgress(this.progress);
          this.callbacks.onRimChanged(activeSpec.id, swatch.id);
          this.render();
        });
        rimRow.appendChild(btn);
      }
      customContent.appendChild(rimRow);

      // 0c. Saudi License Plate Editor (Front & Rear Bumpers)
      const plateLabel = document.createElement('div');
      plateLabel.className = 'custom-section-label';
      plateLabel.textContent = 'اللوحة السعودية (أمامي وخلفي):';
      customContent.appendChild(plateLabel);

      const plateEditor = document.createElement('div');
      plateEditor.className = 'plate-editor';

      const platePreviewWrap = document.createElement('div');
      platePreviewWrap.className = 'plate-preview-wrap';
      const renderPlateCanvas = (cfg: SaudiPlateConfig): void => {
        platePreviewWrap.innerHTML = '';
        const plateCanvas = createSaudiPlateCanvas(cfg);
        plateCanvas.className = 'plate-preview-canvas';
        platePreviewWrap.appendChild(plateCanvas);
      };
      renderPlateCanvas(currentPlate);

      const plateControls = document.createElement('div');
      plateControls.className = 'plate-controls';

      const lettersInput = document.createElement('input');
      lettersInput.type = 'text';
      lettersInput.className = 'plate-input';
      lettersInput.maxLength = 7;
      lettersInput.placeholder = 'الأحرف (مثال: ح س م أو KSA)';
      lettersInput.value = currentPlate.letters;
      lettersInput.setAttribute('aria-label', 'أحرف اللوحة السعودية');

      const numbersInput = document.createElement('input');
      numbersInput.type = 'text';
      numbersInput.className = 'plate-input plate-input-num';
      numbersInput.maxLength = 4;
      numbersInput.dir = 'ltr';
      numbersInput.placeholder = 'الأرقام (1-4)';
      numbersInput.value = currentPlate.numbers;
      numbersInput.setAttribute('aria-label', 'أرقام اللوحة السعودية');

      const ksaLabel = document.createElement('label');
      ksaLabel.className = 'plate-ksa-toggle';
      const ksaCheckbox = document.createElement('input');
      ksaCheckbox.type = 'checkbox';
      ksaCheckbox.checked = currentPlate.showKsaStrip;
      const ksaText = document.createElement('span');
      ksaText.textContent = 'شريط السعودية (KSA)';
      ksaLabel.append(ksaCheckbox, ksaText);

      const applyPlateBtn = document.createElement('button');
      applyPlateBtn.type = 'button';
      applyPlateBtn.className = 'plate-apply-btn';
      applyPlateBtn.textContent = 'تطبيق اللوحة';

      const commitPlate = (refreshThumb: boolean): void => {
        const nextPlate = sanitizeSaudiPlate({
          letters: lettersInput.value,
          numbers: numbersInput.value,
          showKsaStrip: ksaCheckbox.checked,
        });
        renderPlateCanvas(nextPlate);
        this.progress.vehiclePlates[activeSpec.id] = nextPlate;
        savePlayerProgress(this.progress);
        this.callbacks.onPlateChanged(activeSpec.id, nextPlate);
        if (refreshThumb) {
          loadCustomPreview(currentSwatch.hex, currentInteriorSwatch.hex, nextPlate);
        }
      };

      lettersInput.addEventListener('input', () => commitPlate(false));
      numbersInput.addEventListener('input', () => commitPlate(false));
      ksaCheckbox.addEventListener('change', () => commitPlate(true));
      applyPlateBtn.addEventListener('click', () => {
        const nextPlate = sanitizeSaudiPlate({
          letters: lettersInput.value,
          numbers: numbersInput.value,
          showKsaStrip: ksaCheckbox.checked,
        });
        lettersInput.value = nextPlate.letters;
        numbersInput.value = nextPlate.numbers;
        commitPlate(true);
      });

      plateControls.append(lettersInput, numbersInput, ksaLabel, applyPlateBtn);
      plateEditor.append(platePreviewWrap, plateControls);
      customContent.appendChild(plateEditor);

      customCard.appendChild(customPreview);
      customCard.appendChild(customContent);
      this.upgradesGridEl.appendChild(customCard);

      // 1. Starter Diff-Lock Unlock Upgrade
      const diffUnlocked = this.progress.upgrades.diffLockUnlocked;
      const diffCard = document.createElement('div');
      diffCard.className = `garage-card${diffUnlocked ? ' is-active' : ''}`;
      diffCard.innerHTML = `
        <div class="garage-card-head">
          <div>
            <div class="garage-car-name">قفل الدفرنس (للرنج روفر)</div>
            <div class="garage-car-tier">ترقية أساسية</div>
          </div>
          <span class="garage-engine-tag" dir="ltr">DIFF</span>
        </div>
        <p class="garage-car-desc">يفتح قفل الدفرنس (L) على مركبة البداية لتجاوز تغريز 85% بسهولة.</p>
      `;
      const diffBtn = document.createElement('button');
      diffBtn.type = 'button';
      diffBtn.className = 'garage-action-btn';
      if (diffUnlocked) {
        diffBtn.textContent = 'مفعّل';
        diffBtn.disabled = true;
        diffBtn.classList.add('btn-equipped');
      } else {
        diffBtn.textContent = `فتح · ${DIFFLOCK_UNLOCK_COST} ريال`;
        diffBtn.disabled = this.progress.cashSar < DIFFLOCK_UNLOCK_COST;
        diffBtn.classList.add('btn-buy');
        diffBtn.addEventListener('click', () => {
          if (this.progress.cashSar < DIFFLOCK_UNLOCK_COST) return;
          this.progress.cashSar -= DIFFLOCK_UNLOCK_COST;
          this.progress.upgrades.diffLockUnlocked = true;
          savePlayerProgress(this.progress);
          this.callbacks.onUpgradesChanged();
          this.render();
        });
      }
      diffCard.appendChild(diffBtn);
      this.upgradesGridEl.appendChild(diffCard);

      // 2. Tiered Mechanical Upgrades
      for (const def of UPGRADE_DEFS) {
        const level = this.progress.upgrades[def.key];
        const maxed = level >= def.costs.length;
        const nextCost = maxed ? 0 : def.costs[level];

        const card = document.createElement('div');
        card.className = 'garage-card';
        card.innerHTML = `
          <div class="garage-card-head">
            <div>
              <div class="garage-car-name">${def.nameAr}</div>
              <div class="garage-car-tier">المستوى ${level} / ${def.costs.length}</div>
            </div>
            <span class="garage-engine-tag" dir="ltr">LV ${level}</span>
          </div>
          <p class="garage-car-desc">${def.descAr}</p>
          <div class="hud-bar-track"><div class="hud-bar-fill tow-fill" style="width:${(level / def.costs.length) * 100}%"></div></div>
        `;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'garage-action-btn';
        if (maxed) {
          btn.textContent = 'أقصى مستوى';
          btn.disabled = true;
          btn.classList.add('btn-equipped');
        } else {
          btn.textContent = `ترقية · ${nextCost} ريال`;
          btn.disabled = this.progress.cashSar < nextCost;
          btn.classList.add('btn-buy');
          btn.addEventListener('click', () => {
            if (this.progress.cashSar < nextCost) return;
            this.progress.cashSar -= nextCost;
            this.progress.upgrades[def.key] = level + 1;
            savePlayerProgress(this.progress);
            this.callbacks.onUpgradesChanged();
            this.render();
          });
        }
        card.appendChild(btn);
        this.upgradesGridEl.appendChild(card);
      }
    } catch (err) {
      console.warn('[desert-offroad] Failed to render Garage upgrades tab:', err);
    }
  }
}
