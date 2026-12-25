import {
  getCaughtItemPriceSar,
  getTotalWeight,
  WILDLIFE_SPECS,
} from '../game/hunting.ts';
import {
  getEffectiveMagSize,
  getScopeZoomFactor,
  SCOPE_UPGRADE_COSTS,
  WEAPON_ORDER,
  WEAPON_SPECS,
} from '../game/weapons.ts';
import {
  savePlayerProgress,
  validateProgress,
  type GarageUpgrades,
  type PlayerProgress,
  type WeaponId,
} from '../lib/progression.ts';
import { getEffectiveCargoCapacity, getVehicleSpec } from '../lib/vehicles.ts';

export interface HuntingShopCallbacks {
  onUpgradesChanged(): void;
  onWeaponSelected(id: WeaponId): void;
}

type ShopTab = 'sell' | 'weapons' | 'ammo' | 'vehicle';

interface VehiclePerkDef {
  key: keyof Omit<GarageUpgrades, 'diffLockUnlocked'>;
  nameAr: string;
  descAr: string;
  costs: [number, number, number];
}

const VEHICLE_PERK_DEFS: VehiclePerkDef[] = [
  {
    key: 'cargoLevel',
    nameAr: 'توسعة شنطة السيارة (سعة الصيد)',
    descAr: '+3 خانات سعة صيد إضافية لكل مستوى لحمل أرانب وضبان وحمام أكثر',
    costs: [180, 340, 560],
  },
  {
    key: 'winchLevel',
    nameAr: 'ونش وواير سحب ثقيل',
    descAr: 'يفعّل السحب ويزيد قوة سحب السيارات المغرزة في الصحراء',
    costs: [200, 350, 550],
  },
  {
    key: 'engineLevel',
    nameAr: 'قوة المحرك',
    descAr: '+8% عزم دفع إضافي لكل مستوى لتسلق الطعوس ومطاردة الصيد',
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
    descAr: 'خلوص أرضي أعلى وثبات ممتاز على الكثبان',
    costs: [200, 400, 650],
  },
];

/**
 * Arabic RTL "بيع الصيد" kiosk modal controller:
 * - Sell game unloaded from the vehicle trunk (+ carried game) for cash (ريال)
 * - Upgrade weapons (شدقن, ساكتون, فرد) & scope (منظار الساكتون)
 * - Buy ammo packs per weapon
 * - Upgrade vehicle cargo capacity, winch, and off-road performance
 */
export class HuntingShopController {
  private readonly modalEl: HTMLElement;
  private readonly cashEl: HTMLElement;
  private readonly trunkSummaryEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly closeBtnEl: HTMLButtonElement;
  private readonly tabButtons: Record<ShopTab, HTMLButtonElement>;

  private readonly progress: PlayerProgress;
  private readonly callbacks: HuntingShopCallbacks;
  private isOpenState = false;
  private activeTab: ShopTab = 'sell';
  private statusNotice = '';

  constructor(progress: PlayerProgress, callbacks: HuntingShopCallbacks) {
    this.progress = validateProgress(progress);
    this.callbacks = callbacks;

    this.modalEl = document.getElementById('hunting-shop-modal')!;
    this.cashEl = document.getElementById('shop-cash')!;
    this.trunkSummaryEl = document.getElementById('shop-trunk-summary')!;
    this.bodyEl = document.getElementById('shop-content-grid')!;
    this.closeBtnEl = document.getElementById('btn-shop-close') as HTMLButtonElement;

    this.tabButtons = {
      sell: document.getElementById('tab-shop-sell') as HTMLButtonElement,
      weapons: document.getElementById('tab-shop-weapons') as HTMLButtonElement,
      ammo: document.getElementById('tab-shop-ammo') as HTMLButtonElement,
      vehicle: document.getElementById('tab-shop-vehicle') as HTMLButtonElement,
    };

    if (
      !this.modalEl ||
      !this.cashEl ||
      !this.trunkSummaryEl ||
      !this.bodyEl ||
      !this.closeBtnEl ||
      !this.tabButtons.sell ||
      !this.tabButtons.weapons ||
      !this.tabButtons.ammo ||
      !this.tabButtons.vehicle
    ) {
      throw new Error('Missing hunting shop modal DOM elements in index.html');
    }

    this.modalEl.hidden = true;
    this.modalEl.setAttribute('aria-hidden', 'true');

    // Delegated click handler so close button, backdrop & tabs never detach across re-renders
    this.modalEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      if (target === this.modalEl) {
        e.stopPropagation();
        this.close();
        return;
      }
      if (target.closest('#btn-shop-close')) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
        return;
      }

      const tabBtn = target.closest('[data-shop-tab]') as HTMLElement | null;
      if (tabBtn) {
        const tab = tabBtn.dataset.shopTab as ShopTab | undefined;
        if (tab && tab in this.tabButtons) {
          this.activeTab = tab;
          this.statusNotice = '';
          this.render();
        }
      }
    });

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

  public open(initialTab: ShopTab = 'sell'): void {
    this.activeTab = initialTab;
    this.statusNotice = '';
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
      const activeSpec = getVehicleSpec(this.progress.activeVehicleId);
      const trunkCap = getEffectiveCargoCapacity(activeSpec, this.progress.upgrades);
      const trunkWeight = getTotalWeight(this.progress.hunting.trunkInventory);

      this.cashEl.textContent = `${this.progress.cashSar} ريال`;
      this.trunkSummaryEl.textContent = `${trunkWeight} / ${trunkCap}`;

      for (const key of Object.keys(this.tabButtons) as ShopTab[]) {
        this.tabButtons[key].classList.toggle('active', this.activeTab === key);
      }

      this.bodyEl.innerHTML = '';

      if (this.statusNotice) {
        const banner = document.createElement('div');
        banner.className = 'shop-notice';
        banner.textContent = this.statusNotice;
        this.bodyEl.appendChild(banner);
      }

      if (this.activeTab === 'sell') {
        this.renderSellTab();
      } else if (this.activeTab === 'weapons') {
        this.renderWeaponsTab();
      } else if (this.activeTab === 'ammo') {
        this.renderAmmoTab();
      } else {
        this.renderVehicleTab();
      }
    } catch (err) {
      console.error('[desert-offroad] HuntingShopController.render failed:', err);
      this.bodyEl.innerHTML =
        '<div class="shop-notice">تعذّر عرض قائمة كشك بيع الصيد — يمكنك الإغلاق والمحاولة مرة أخرى.</div>';
    }
  }

  private renderSellTab(): void {
    const h = this.progress.hunting;
    const allItems = [
      ...h.trunkInventory.map((item, idx) => ({ item, source: 'trunk' as const, idx })),
      ...h.carriedInventory.map((item, idx) => ({ item, source: 'carried' as const, idx })),
    ];

    const totalValue = allItems.reduce((sum, entry) => sum + getCaughtItemPriceSar(entry.item), 0);

    // Summary & bulk sell header card
    const summaryCard = document.createElement('div');
    summaryCard.className = 'garage-card shop-wide-card';
    summaryCard.innerHTML = `
      <div class="garage-card-head">
        <div>
          <div class="garage-car-name">تفريغ وبيع صيد الشنطة</div>
          <div class="garage-car-tier">الشنطة: ${h.trunkInventory.length} صيد · معك: ${h.carriedInventory.length} صيد · إجمالي الصيد: ${h.totalHunted}</div>
        </div>
        <span class="garage-engine-tag">${totalValue} ريال</span>
      </div>
      <p class="garage-car-desc">
        الأسعار: حمامة (90 ريال · حية 165 ريال) · جربوع (110 ريال) · ضب (180 ريال) · أرنب بري (260 ريال).
      </p>
    `;

    const sellAllBtn = document.createElement('button');
    sellAllBtn.type = 'button';
    sellAllBtn.className = 'garage-action-btn btn-buy';
    sellAllBtn.disabled = allItems.length === 0;
    sellAllBtn.textContent =
      allItems.length > 0 ? `بيع كل الصيد · +${totalValue} ريال` : 'الشنطة فارغة — اصطد أولاً ثم حمّل الصيد بالشنطة';
    sellAllBtn.addEventListener('click', () => {
      if (allItems.length === 0) return;
      this.progress.cashSar += totalValue;
      h.trunkInventory = [];
      h.carriedInventory = [];
      savePlayerProgress(this.progress);
      this.statusNotice = `تم بيع كل الصيد بنجاح! +${totalValue} ريال`;
      this.render();
    });
    summaryCard.appendChild(sellAllBtn);
    this.bodyEl.appendChild(summaryCard);

    // Individual caught items list
    for (const entry of allItems) {
      const spec = WILDLIFE_SPECS[entry.item.species];
      const price = getCaughtItemPriceSar(entry.item);
      const card = document.createElement('div');
      card.className = 'garage-card';
      card.innerHTML = `
        <div class="garage-card-head">
          <div>
            <div class="garage-car-name">${spec.nameAr}${entry.item.live ? ' (حيّة!)' : ''}</div>
            <div class="garage-car-tier">${entry.source === 'trunk' ? 'في شنطة السيارة' : 'محمول باليد'} · سعة ${entry.item.weight}</div>
          </div>
          <span class="garage-engine-tag">${price} ريال</span>
        </div>
      `;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'garage-action-btn btn-select';
      btn.textContent = `بيع · +${price} ريال`;
      btn.addEventListener('click', () => {
        if (entry.source === 'trunk') {
          h.trunkInventory.splice(entry.idx, 1);
        } else {
          h.carriedInventory.splice(entry.idx, 1);
        }
        this.progress.cashSar += price;
        savePlayerProgress(this.progress);
        this.statusNotice = `تم بيع ${spec.nameAr} بمبلغ +${price} ريال`;
        this.render();
      });
      card.appendChild(btn);
      this.bodyEl.appendChild(card);
    }
  }

  private renderWeaponsTab(): void {
    const w = this.progress.hunting.weapons;

    // 1. Scope Upgrade Card (منظار الساكتون)
    const scopeLv = w.scopeLevel;
    const scopeMax = scopeLv >= SCOPE_UPGRADE_COSTS.length;
    const scopeCost = scopeMax ? 0 : SCOPE_UPGRADE_COSTS[scopeLv];
    const scopeCard = document.createElement('div');
    scopeCard.className = 'garage-card is-active';
    scopeCard.innerHTML = `
      <div class="garage-card-head">
        <div>
          <div class="garage-car-name">منظار الساكتون (زوم)</div>
          <div class="garage-car-tier">التكبير الحالي: ${getScopeZoomFactor(scopeLv).toFixed(1)}× · المستوى ${scopeLv}/${SCOPE_UPGRADE_COSTS.length}</div>
        </div>
        <span class="garage-engine-tag" dir="ltr">Z / RMB</span>
      </div>
      <p class="garage-car-desc">يرفع قوة التكبير ودقة التصويب بالساكتون لصيد الضبان والأرانب من مسافات بعيدة.</p>
      <div class="hud-bar-track"><div class="hud-bar-fill tow-fill" style="width:${(scopeLv / SCOPE_UPGRADE_COSTS.length) * 100}%"></div></div>
    `;
    const scopeBtn = document.createElement('button');
    scopeBtn.type = 'button';
    scopeBtn.className = 'garage-action-btn';
    if (scopeMax) {
      scopeBtn.textContent = 'أقصى تكبير للمنظار';
      scopeBtn.disabled = true;
      scopeBtn.classList.add('btn-equipped');
    } else {
      scopeBtn.textContent = `تطوير المنظار · ${scopeCost} ريال`;
      scopeBtn.disabled = this.progress.cashSar < scopeCost;
      scopeBtn.classList.add('btn-buy');
      scopeBtn.addEventListener('click', () => {
        if (this.progress.cashSar < scopeCost) return;
        this.progress.cashSar -= scopeCost;
        w.scopeLevel += 1;
        savePlayerProgress(this.progress);
        this.statusNotice = `تم تطوير منظار الساكتون إلى ${getScopeZoomFactor(w.scopeLevel).toFixed(1)}×!`;
        this.render();
      });
    }
    scopeCard.appendChild(scopeBtn);
    this.bodyEl.appendChild(scopeCard);

    // 2. Three Weapons Cards (شدقن، ساكتون، فرد)
    for (const id of WEAPON_ORDER) {
      const spec = WEAPON_SPECS[id];
      const lv = w.levels[id];
      const maxed = lv >= spec.upgradeCosts.length;
      const nextCost = maxed ? 0 : spec.upgradeCosts[lv];
      const isEquipped = w.activeWeapon === id;

      const card = document.createElement('div');
      card.className = `garage-card${isEquipped ? ' is-active' : ''}`;
      card.innerHTML = `
        <div class="garage-card-head">
          <div>
            <div class="garage-car-name">${spec.nameAr}</div>
            <div class="garage-car-tier">المستوى ${lv}/${spec.upgradeCosts.length} · المخزن ${getEffectiveMagSize(id, lv)}</div>
          </div>
          <span class="garage-engine-tag" dir="ltr">[${spec.keyHint}]</span>
        </div>
        <p class="garage-car-desc">${spec.descAr}</p>
        <div class="hud-bar-track"><div class="hud-bar-fill rpm-fill" style="width:${((lv + 1) / 4) * 100}%"></div></div>
      `;

      const row = document.createElement('div');
      row.className = 'hud-action-row';

      const equipBtn = document.createElement('button');
      equipBtn.type = 'button';
      equipBtn.className = `garage-action-btn ${isEquipped ? 'btn-equipped' : 'btn-select'}`;
      equipBtn.textContent = isEquipped ? 'مجهّز' : 'تجهيز';
      equipBtn.disabled = isEquipped;
      equipBtn.addEventListener('click', () => {
        this.callbacks.onWeaponSelected(id);
        this.render();
      });

      const upgBtn = document.createElement('button');
      upgBtn.type = 'button';
      upgBtn.className = `garage-action-btn ${maxed ? 'btn-equipped' : 'btn-buy'}`;
      if (maxed) {
        upgBtn.textContent = 'أقصى مستوى';
        upgBtn.disabled = true;
      } else {
        upgBtn.textContent = `تطوير · ${nextCost} ريال`;
        upgBtn.disabled = this.progress.cashSar < nextCost;
        upgBtn.addEventListener('click', () => {
          if (this.progress.cashSar < nextCost) return;
          this.progress.cashSar -= nextCost;
          w.levels[id] = lv + 1;
          w.ammoInMag[id] = getEffectiveMagSize(id, w.levels[id]);
          savePlayerProgress(this.progress);
          this.statusNotice = `تم تطوير ${spec.nameAr} إلى المستوى ${w.levels[id]}!`;
          this.render();
        });
      }

      row.append(equipBtn, upgBtn);
      card.appendChild(row);
      this.bodyEl.appendChild(card);
    }
  }

  private renderAmmoTab(): void {
    const w = this.progress.hunting.weapons;

    for (const id of WEAPON_ORDER) {
      const spec = WEAPON_SPECS[id];
      const mag = w.ammoInMag[id];
      const reserve = w.ammoReserve[id];

      const card = document.createElement('div');
      card.className = 'garage-card';
      card.innerHTML = `
        <div class="garage-card-head">
          <div>
            <div class="garage-car-name">رصاص ${spec.nameAr}</div>
            <div class="garage-car-tier">الذخيرة الحالية: ${mag} + ${reserve} احتياط</div>
          </div>
          <span class="garage-engine-tag" dir="ltr">+${spec.ammoPackSize}</span>
        </div>
        <p class="garage-car-desc">صندوق ذخيرة كامل لـ ${spec.nameAr} (${spec.ammoPackSize} طلقة).</p>
      `;

      const buyBtn = document.createElement('button');
      buyBtn.type = 'button';
      buyBtn.className = 'garage-action-btn btn-buy';
      buyBtn.textContent = `شراء ${spec.ammoPackSize} طلقة · ${spec.ammoPackCostSar} ريال`;
      buyBtn.disabled = this.progress.cashSar < spec.ammoPackCostSar;
      buyBtn.addEventListener('click', () => {
        if (this.progress.cashSar < spec.ammoPackCostSar) return;
        this.progress.cashSar -= spec.ammoPackCostSar;
        w.ammoReserve[id] += spec.ammoPackSize;
        if (w.ammoInMag[id] === 0) {
          const take = Math.min(getEffectiveMagSize(id, w.levels[id]), w.ammoReserve[id]);
          w.ammoInMag[id] = take;
          w.ammoReserve[id] -= take;
        }
        savePlayerProgress(this.progress);
        this.statusNotice = `تم شراء ${spec.ammoPackSize} طلقة لـ ${spec.nameAr}!`;
        this.render();
      });

      card.appendChild(buyBtn);
      this.bodyEl.appendChild(card);
    }
  }

  private renderVehicleTab(): void {
    const activeSpec = getVehicleSpec(this.progress.activeVehicleId);
    const cap = getEffectiveCargoCapacity(activeSpec, this.progress.upgrades);

    const infoCard = document.createElement('div');
    infoCard.className = 'garage-card shop-wide-card';
    infoCard.innerHTML = `
      <div class="garage-card-head">
        <div>
          <div class="garage-car-name">تجهيزات ${activeSpec.nameAr} للصيد والبر</div>
          <div class="garage-car-tier">سعة الشنطة الحالية: ${cap} خانة · لتغيير السيارة أو الألوان توجه إلى ورشة الكراج</div>
        </div>
        <span class="garage-engine-tag">سعة ${cap}</span>
      </div>
    `;
    this.bodyEl.appendChild(infoCard);

    for (const def of VEHICLE_PERK_DEFS) {
      const level = this.progress.upgrades[def.key] ?? 0;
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
          this.statusNotice = `تمت ترقية ${def.nameAr} إلى المستوى ${level + 1}!`;
          this.render();
        });
      }
      card.appendChild(btn);
      this.bodyEl.appendChild(card);
    }
  }
}
