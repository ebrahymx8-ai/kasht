import type { HorseHudState } from '../game/horses.ts';
import type { HuntingHudState } from '../game/hunting.ts';
import type { MultiplayerHudState } from '../game/multiplayer.ts';
import type { WeaponHudState } from '../game/weapons.ts';
import type { CharacterId } from '../lib/characters.ts';
import type { WeaponId } from '../lib/progression.ts';
import { clamp } from '../lib/terrain.ts';
import type { VehicleConfig, VehicleState } from '../lib/vehiclePhysics.ts';
import type { TowHudState } from '../scene/towSystem.ts';
import type { VehicleAccessoryState } from '../scene/vehicleAccessories.ts';
import type { WeatherPreset, WeatherSnapshot } from '../scene/weatherSystem.ts';

export interface WorkshopHudState {
  inWorkshopBay: boolean;
  inHuntingShopZone?: boolean;
  distanceM: number;
  relativeAngleRad: number;
  /** True briefly after player presses G / clicks Garage while outside the workshop bay */
  showGoToWorkshopHint: boolean;
  /** True when standing on foot beside player's own vehicle tires (not servicing a bot) */
  canAdjustOwnTiresOnFoot?: boolean;
  /** Direct on-foot active flag so weapon bar & optical scope never depend on tow/hunting state */
  onFootActive?: boolean;
}

export interface HudActions {
  onAirDown(): void;
  onAirUp(): void;
  onToggleDiffLock(): void;
  onPrimaryRescueAction(): void;
  onToggleOnFoot(): void;
  onToggleGarage(): void;
  onRecoverUpright(): void;
  onToggleFullscreen(): void;
  onInstallApp(): void;
  onSelectWeapon(id: WeaponId): void;
  onReloadWeapon(): void;
  onToggleScope(): void;
  onHuntingInteract(): void;
  onOpenMultiplayer(): void;
  onTogglePassengerRide(): void;
  onToggleHorseMount(): void;
  onCycleHeadlights(): void;
  onToggleBlinker(mode: 'left' | 'right' | 'hazard'): void;
  onTogglePanel(panel: 'hood' | 'trunk' | 'doorFL' | 'doorFR'): void;
  onSelectWeather(preset: WeatherPreset): void;
  onCycleTornadoFrequency(): void;
  onCycleTornadoIntensity(): void;
  onToggleTornadoAudio(): void;
  onTriggerTornadoNow(): void;
  onSelectCharacter(id: CharacterId): void;
}

export class HudController {
  private readonly speedEl: HTMLElement;
  private readonly gearEl: HTMLElement;
  private readonly rpmEl: HTMLElement;
  private readonly rpmBarEl: HTMLElement;
  private readonly psiEl: HTMLElement;
  private readonly psiBarEl: HTMLElement;
  private readonly psiWarnEl: HTMLElement;
  private readonly diffBtnEl: HTMLButtonElement;
  private readonly diffStateEl: HTMLElement;
  private readonly diffHintEl: HTMLElement;
  private readonly bogEl: HTMLElement;
  private readonly bogBarEl: HTMLElement;
  private readonly flipAlertEl: HTMLElement;
  private readonly trapAlertEl: HTMLElement;
  private readonly trapTextEl: HTMLElement;
  private readonly distressBannerEl: HTMLElement;
  private readonly distressArrowEl: HTMLElement;
  private readonly distressTextEl: HTMLElement;
  private readonly distressDistEl: HTMLElement;
  private readonly rescueToastEl: HTMLElement;
  private readonly rescueToastTextEl: HTMLElement;
  private readonly cashEl: HTMLElement;
  private readonly rescueCountEl: HTMLElement;
  private readonly towBtnEl: HTMLButtonElement;
  private readonly towLabelEl: HTMLElement;
  private readonly towKeyEl: HTMLElement;
  private readonly onFootBtnEl: HTMLButtonElement;
  private readonly onFootLabelEl: HTMLElement;
  private readonly towProgressWrapEl: HTMLElement;
  private readonly towProgressBarEl: HTMLElement;

  private readonly airDownBtn: HTMLButtonElement;
  private readonly airUpBtn: HTMLButtonElement;
  private readonly garageBtn: HTMLButtonElement;
  private readonly recoverBtn: HTMLButtonElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly fullscreenLabelEl: HTMLElement;
  private readonly installAppBtn: HTMLButtonElement;
  private readonly loadingPillEl: HTMLElement;
  private readonly workshopBannerEl: HTMLElement;
  private readonly workshopArrowEl: HTMLElement;
  private readonly workshopTextEl: HTMLElement;
  private readonly workshopDistEl: HTMLElement;

  // Hunting & Weapons HUD elements
  private readonly huntingBarEl: HTMLElement;
  private readonly scopeOverlayEl: HTMLElement;
  private readonly scopeZoomBadgeEl: HTMLElement;
  private readonly footCrosshairEl: HTMLElement;
  private readonly wpnBtns: Record<WeaponId, HTMLButtonElement>;
  private readonly ammoMagEl: HTMLElement;
  private readonly ammoResEl: HTMLElement;
  private readonly reloadBtnEl: HTMLButtonElement;
  private readonly scopeBtnEl: HTMLButtonElement;
  private readonly carryStatusEl: HTMLElement;
  private readonly trunkStatusEl: HTMLElement;
  private readonly huntingInteractBtnEl: HTMLButtonElement;
  private readonly huntingInteractLabelEl: HTMLElement;
  private readonly mpBtnEl: HTMLButtonElement;
  private readonly mpLabelEl: HTMLElement;
  private readonly rideOfferBannerEl: HTMLElement;
  private readonly rideOfferBtnEl: HTMLButtonElement;
  private readonly rideOfferTextEl: HTMLElement;
  private readonly stableArrowEl: HTMLElement | null;
  private readonly stableDistEl: HTMLElement | null;
  private readonly horseHudEl: HTMLElement | null;
  private readonly horseNameEl: HTMLElement | null;
  private readonly horseGaitEl: HTMLElement | null;
  private readonly horseSpeedEl: HTMLElement | null;
  private readonly horseStaminaBarEl: HTMLElement | null;
  private rideBannerAction: 'passenger' | 'horse' = 'passenger';
  // Mobile touch deck synced elements
  private readonly touchPrimaryBtnEl: HTMLButtonElement | null;
  private readonly touchOnFootBtnEl: HTMLButtonElement | null;
  private readonly touchScopeBtnEl: HTMLButtonElement | null;
  private readonly touchDiffBtnEl: HTMLButtonElement | null;
  private readonly touchMpBtnEl: HTMLButtonElement | null;
  private readonly touchWeaponsRowEl: HTMLElement | null;
  private readonly touchWpnBtns: Record<WeaponId, HTMLButtonElement | null>;
  // Vehicle lights, blinkers & openable panels drawer elements
  private readonly vehDrawerBtnEl: HTMLButtonElement | null;
  private readonly vehDrawerEl: HTMLElement | null;
  private readonly indLeftEl: HTMLElement | null;
  private readonly indRightEl: HTMLElement | null;
  private readonly indLightsEl: HTMLElement | null;
  private readonly vehLightsBtnEl: HTMLButtonElement | null;
  private readonly vehLightsLblEl: HTMLElement | null;
  private readonly vehHazardBtnEl: HTMLButtonElement | null;
  private readonly vehBlinkLBtnEl: HTMLButtonElement | null;
  private readonly vehBlinkRBtnEl: HTMLButtonElement | null;
  private readonly vehHoodBtnEl: HTMLButtonElement | null;
  private readonly vehTrunkBtnEl: HTMLButtonElement | null;
  private readonly vehDoorFLBtnEl: HTMLButtonElement | null;
  private readonly vehDoorFRBtnEl: HTMLButtonElement | null;
  // Day/Night cycle & Weather HUD elements
  private readonly dayPhaseEl: HTMLElement | null;
  private readonly tornadoCountdownEl: HTMLElement | null;
  private readonly weatherBadgeEl: HTMLElement | null;
  private readonly sandstormBannerEl: HTMLElement | null;
  private readonly sandstormBannerTextEl: HTMLElement | null;
  private readonly weatherBtns: Record<WeatherPreset, HTMLButtonElement | null>;
  private readonly tornadoFreqBtnEl: HTMLButtonElement | null;
  private readonly tornadoIntensityBtnEl: HTMLButtonElement | null;
  private readonly tornadoAudioBtnEl: HTMLButtonElement | null;
  private readonly tornadoNowBtnEl: HTMLButtonElement | null;
  private readonly characterBtns: Record<CharacterId, HTMLButtonElement | null>;
  private weatherToastMessage: string | null = null;

  private readonly onAirDownClick: () => void;
  private readonly onAirUpClick: () => void;
  private readonly onDiffClick: () => void;
  private readonly onTowClick: () => void;
  private readonly onFootClick: () => void;
  private readonly onGarageClick: () => void;
  private readonly onRecoverClick: () => void;
  private readonly onFullscreenClick: () => void;
  private readonly onInstallAppClick: () => void;

  constructor(actions: HudActions) {
    this.speedEl = document.getElementById('hud-speed')!;
    this.gearEl = document.getElementById('hud-gear')!;
    this.rpmEl = document.getElementById('hud-rpm')!;
    this.rpmBarEl = document.getElementById('hud-rpm-bar')!;
    this.psiEl = document.getElementById('hud-psi')!;
    this.psiBarEl = document.getElementById('hud-psi-bar')!;
    this.psiWarnEl = document.getElementById('hud-psi-warning')!;
    this.diffBtnEl = document.getElementById('btn-difflock') as HTMLButtonElement;
    this.diffStateEl = document.getElementById('hud-difflock-state')!;
    this.diffHintEl = document.getElementById('hud-difflock-hint')!;
    this.bogEl = document.getElementById('hud-bogging')!;
    this.bogBarEl = document.getElementById('hud-bogging-bar')!;
    this.flipAlertEl = document.getElementById('flip-alert')!;
    this.trapAlertEl = document.getElementById('difflock-trap-alert')!;
    this.trapTextEl = document.getElementById('difflock-trap-text')!;
    this.distressBannerEl = document.getElementById('distress-banner')!;
    this.distressArrowEl = document.getElementById('distress-arrow')!;
    this.distressTextEl = document.getElementById('distress-text')!;
    this.distressDistEl = document.getElementById('distress-distance')!;
    this.rescueToastEl = document.getElementById('rescue-toast')!;
    this.rescueToastTextEl = document.getElementById('rescue-toast-text')!;
    this.cashEl = document.getElementById('hud-cash')!;
    this.rescueCountEl = document.getElementById('hud-rescue-count')!;
    this.towBtnEl = document.getElementById('btn-tow') as HTMLButtonElement;
    this.towLabelEl = document.getElementById('hud-tow-label')!;
    this.towKeyEl = document.getElementById('hud-tow-key')!;
    this.onFootBtnEl = document.getElementById('btn-onfoot') as HTMLButtonElement;
    this.onFootLabelEl = document.getElementById('hud-foot-label')!;
    this.towProgressWrapEl = document.getElementById('hud-tow-progress-wrap')!;
    this.towProgressBarEl = document.getElementById('hud-tow-progress-bar')!;
    this.airDownBtn = document.getElementById('btn-air-down') as HTMLButtonElement;
    this.airUpBtn = document.getElementById('btn-air-up') as HTMLButtonElement;
    this.garageBtn = document.getElementById('btn-garage') as HTMLButtonElement;
    this.recoverBtn = document.getElementById('btn-recover') as HTMLButtonElement;
    this.fullscreenBtn = document.getElementById('btn-fullscreen') as HTMLButtonElement;
    this.fullscreenLabelEl = document.getElementById('hud-fullscreen-label')!;
    this.installAppBtn = document.getElementById('btn-install-app') as HTMLButtonElement;
    this.loadingPillEl = document.getElementById('model-loading-pill')!;
    this.workshopBannerEl = document.getElementById('workshop-banner')!;
    this.workshopArrowEl = document.getElementById('workshop-arrow')!;
    this.workshopTextEl = document.getElementById('workshop-text')!;
    this.workshopDistEl = document.getElementById('workshop-distance')!;

    this.huntingBarEl = document.getElementById('hunting-bar')!;
    this.scopeOverlayEl = document.getElementById('scope-overlay')!;
    this.scopeZoomBadgeEl = document.getElementById('scope-zoom-badge')!;
    this.footCrosshairEl = document.getElementById('foot-crosshair')!;
    this.wpnBtns = {
      shotgun: document.getElementById('btn-wpn-shotgun') as HTMLButtonElement,
      air_rifle: document.getElementById('btn-wpn-air-rifle') as HTMLButtonElement,
      pistol: document.getElementById('btn-wpn-pistol') as HTMLButtonElement,
    };
    this.ammoMagEl = document.getElementById('hud-ammo-mag')!;
    this.ammoResEl = document.getElementById('hud-ammo-res')!;
    this.reloadBtnEl = document.getElementById('btn-reload') as HTMLButtonElement;
    this.scopeBtnEl = document.getElementById('btn-scope') as HTMLButtonElement;
    this.carryStatusEl = document.getElementById('hud-carry-status')!;
    this.trunkStatusEl = document.getElementById('hud-trunk-status')!;
    this.huntingInteractBtnEl = document.getElementById('btn-hunting-interact') as HTMLButtonElement;
    this.huntingInteractLabelEl = document.getElementById('hud-hunting-interact-label')!;
    this.mpBtnEl = document.getElementById('btn-multiplayer') as HTMLButtonElement;
    this.mpLabelEl = document.getElementById('hud-mp-label')!;
    this.rideOfferBannerEl = document.getElementById('ride-offer-banner')!;
    this.rideOfferBtnEl = document.getElementById('btn-ride-offer') as HTMLButtonElement;
    this.rideOfferTextEl = document.getElementById('ride-offer-text')!;
    this.stableArrowEl = document.getElementById('stable-arrow');
    this.stableDistEl = document.getElementById('stable-distance');
    this.horseHudEl = document.getElementById('horse-hud');
    this.horseNameEl = document.getElementById('horse-hud-name');
    this.horseGaitEl = document.getElementById('horse-hud-gait');
    this.horseSpeedEl = document.getElementById('horse-hud-speed');
    this.horseStaminaBarEl = document.getElementById('horse-stamina-bar');
    this.touchPrimaryBtnEl = document.getElementById('touch-btn-primary') as HTMLButtonElement | null;
    this.touchOnFootBtnEl = document.getElementById('touch-btn-onfoot') as HTMLButtonElement | null;
    this.touchScopeBtnEl = document.getElementById('touch-btn-scope') as HTMLButtonElement | null;
    this.touchDiffBtnEl = document.getElementById('touch-btn-diff') as HTMLButtonElement | null;
    this.touchMpBtnEl = document.getElementById('touch-btn-mp') as HTMLButtonElement | null;
    this.touchWeaponsRowEl = document.getElementById('touch-weapons-row');
    this.touchWpnBtns = {
      shotgun: document.getElementById('touch-wpn-1') as HTMLButtonElement | null,
      air_rifle: document.getElementById('touch-wpn-2') as HTMLButtonElement | null,
      pistol: document.getElementById('touch-wpn-3') as HTMLButtonElement | null,
    };
    this.vehDrawerBtnEl = document.getElementById('btn-vehicle-drawer') as HTMLButtonElement | null;
    this.vehDrawerEl = document.getElementById('vehicle-actions-drawer');
    this.indLeftEl = document.getElementById('hud-ind-left');
    this.indRightEl = document.getElementById('hud-ind-right');
    this.indLightsEl = document.getElementById('hud-ind-lights');
    this.vehLightsBtnEl = document.getElementById('btn-veh-lights') as HTMLButtonElement | null;
    this.vehLightsLblEl = document.getElementById('lbl-veh-lights');
    this.vehHazardBtnEl = document.getElementById('btn-veh-hazard') as HTMLButtonElement | null;
    this.vehBlinkLBtnEl = document.getElementById('btn-veh-blink-l') as HTMLButtonElement | null;
    this.vehBlinkRBtnEl = document.getElementById('btn-veh-blink-r') as HTMLButtonElement | null;
    this.vehHoodBtnEl = document.getElementById('btn-veh-hood') as HTMLButtonElement | null;
    this.vehTrunkBtnEl = document.getElementById('btn-veh-trunk') as HTMLButtonElement | null;
    this.vehDoorFLBtnEl = document.getElementById('btn-veh-door-fl') as HTMLButtonElement | null;
    this.vehDoorFRBtnEl = document.getElementById('btn-veh-door-fr') as HTMLButtonElement | null;
    this.dayPhaseEl = document.getElementById('hud-day-phase');
    this.tornadoCountdownEl = document.getElementById('hud-tornado-countdown');
    this.weatherBadgeEl = document.getElementById('hud-weather-badge');
    this.sandstormBannerEl = document.getElementById('sandstorm-banner');
    this.sandstormBannerTextEl = document.getElementById('sandstorm-banner-text');
    this.weatherBtns = {
      auto: document.getElementById('btn-weather-auto') as HTMLButtonElement | null,
      sun: document.getElementById('btn-weather-sun') as HTMLButtonElement | null,
      rain: document.getElementById('btn-weather-rain') as HTMLButtonElement | null,
      night: document.getElementById('btn-weather-night') as HTMLButtonElement | null,
      sandstorm: document.getElementById('btn-weather-sandstorm') as HTMLButtonElement | null,
      dust_tornado: document.getElementById('btn-weather-tornado') as HTMLButtonElement | null,
    };
    (['auto', 'sun', 'rain', 'night', 'sandstorm', 'dust_tornado'] as const).forEach((presetKey) => {
      this.weatherBtns[presetKey]?.addEventListener('click', () => {
        actions.onSelectWeather(presetKey);
        this.weatherBtns[presetKey]?.blur();
      });
    });
    this.tornadoFreqBtnEl = document.getElementById('btn-tornado-freq') as HTMLButtonElement | null;
    this.tornadoIntensityBtnEl = document.getElementById('btn-tornado-intensity') as HTMLButtonElement | null;
    this.tornadoAudioBtnEl = document.getElementById('btn-tornado-audio') as HTMLButtonElement | null;
    this.tornadoNowBtnEl = document.getElementById('btn-tornado-now') as HTMLButtonElement | null;
    this.tornadoFreqBtnEl?.addEventListener('click', () => {
      actions.onCycleTornadoFrequency();
      this.tornadoFreqBtnEl?.blur();
    });
    this.tornadoIntensityBtnEl?.addEventListener('click', () => {
      actions.onCycleTornadoIntensity();
      this.tornadoIntensityBtnEl?.blur();
    });
    this.tornadoAudioBtnEl?.addEventListener('click', () => {
      actions.onToggleTornadoAudio();
      this.tornadoAudioBtnEl?.blur();
    });
    this.tornadoNowBtnEl?.addEventListener('click', () => {
      actions.onTriggerTornadoNow();
      this.tornadoNowBtnEl?.blur();
    });
    this.characterBtns = {
      char_adventurer: document.getElementById('btn-char-adventurer') as HTMLButtonElement | null,
      char_casual: document.getElementById('btn-char-casual') as HTMLButtonElement | null,
      char_tactical: document.getElementById('btn-char-tactical') as HTMLButtonElement | null,
    };
    (['char_adventurer', 'char_casual', 'char_tactical'] as const).forEach((charId) => {
      this.characterBtns[charId]?.addEventListener('click', () => {
        actions.onSelectCharacter(charId);
        this.characterBtns[charId]?.blur();
      });
    });

    this.vehDrawerBtnEl?.addEventListener('click', () => {
      this.toggleVehicleDrawer();
      this.vehDrawerBtnEl?.blur();
    });
    this.vehLightsBtnEl?.addEventListener('click', () => {
      actions.onCycleHeadlights();
      this.vehLightsBtnEl?.blur();
    });
    this.vehHazardBtnEl?.addEventListener('click', () => {
      actions.onToggleBlinker('hazard');
      this.vehHazardBtnEl?.blur();
    });
    this.vehBlinkLBtnEl?.addEventListener('click', () => {
      actions.onToggleBlinker('left');
      this.vehBlinkLBtnEl?.blur();
    });
    this.vehBlinkRBtnEl?.addEventListener('click', () => {
      actions.onToggleBlinker('right');
      this.vehBlinkRBtnEl?.blur();
    });
    this.vehHoodBtnEl?.addEventListener('click', () => {
      actions.onTogglePanel('hood');
      this.vehHoodBtnEl?.blur();
    });
    this.vehTrunkBtnEl?.addEventListener('click', () => {
      actions.onTogglePanel('trunk');
      this.vehTrunkBtnEl?.blur();
    });
    this.vehDoorFLBtnEl?.addEventListener('click', () => {
      actions.onTogglePanel('doorFL');
      this.vehDoorFLBtnEl?.blur();
    });
    this.vehDoorFRBtnEl?.addEventListener('click', () => {
      actions.onTogglePanel('doorFR');
      this.vehDoorFRBtnEl?.blur();
    });

    this.mpBtnEl?.addEventListener('click', () => {
      actions.onOpenMultiplayer();
      this.mpBtnEl.blur();
    });
    this.rideOfferBtnEl?.addEventListener('click', () => {
      if (this.rideBannerAction === 'horse') {
        actions.onToggleHorseMount();
      } else {
        actions.onTogglePassengerRide();
      }
      this.rideOfferBtnEl.blur();
    });

    this.wpnBtns.shotgun.addEventListener('click', () => {
      actions.onSelectWeapon('shotgun');
      this.wpnBtns.shotgun.blur();
    });
    this.wpnBtns.air_rifle.addEventListener('click', () => {
      actions.onSelectWeapon('air_rifle');
      this.wpnBtns.air_rifle.blur();
    });
    this.wpnBtns.pistol.addEventListener('click', () => {
      actions.onSelectWeapon('pistol');
      this.wpnBtns.pistol.blur();
    });
    this.reloadBtnEl.addEventListener('click', () => {
      actions.onReloadWeapon();
      this.reloadBtnEl.blur();
    });
    this.scopeBtnEl.addEventListener('click', () => {
      actions.onToggleScope();
      this.scopeBtnEl.blur();
    });
    this.huntingInteractBtnEl.addEventListener('click', () => {
      actions.onHuntingInteract();
      this.huntingInteractBtnEl.blur();
    });

    this.onAirDownClick = () => {
      actions.onAirDown();
      this.airDownBtn.blur();
    };
    this.onAirUpClick = () => {
      actions.onAirUp();
      this.airUpBtn.blur();
    };
    this.onDiffClick = () => {
      actions.onToggleDiffLock();
      this.diffBtnEl.blur();
    };
    this.onTowClick = () => {
      actions.onPrimaryRescueAction();
      this.towBtnEl.blur();
    };
    this.onFootClick = () => {
      actions.onToggleOnFoot();
      this.onFootBtnEl.blur();
    };
    this.onGarageClick = () => {
      actions.onToggleGarage();
      this.garageBtn.blur();
    };
    this.onRecoverClick = () => {
      actions.onRecoverUpright();
      this.recoverBtn.blur();
    };
    this.onFullscreenClick = () => {
      actions.onToggleFullscreen();
      this.fullscreenBtn.blur();
    };
    this.onInstallAppClick = () => {
      actions.onInstallApp();
      this.installAppBtn.blur();
    };

    this.airDownBtn.addEventListener('click', this.onAirDownClick);
    this.airUpBtn.addEventListener('click', this.onAirUpClick);
    this.diffBtnEl.addEventListener('click', this.onDiffClick);
    this.towBtnEl.addEventListener('click', this.onTowClick);
    this.onFootBtnEl.addEventListener('click', this.onFootClick);
    this.garageBtn.addEventListener('click', this.onGarageClick);
    this.recoverBtn.addEventListener('click', this.onRecoverClick);
    this.fullscreenBtn.addEventListener('click', this.onFullscreenClick);
    this.installAppBtn.addEventListener('click', this.onInstallAppClick);
  }

  public setModelLoading(loading: boolean): void {
    this.loadingPillEl.classList.toggle('hidden', !loading);
  }

  public setFullscreenState(isFullscreen: boolean): void {
    this.fullscreenBtn.classList.toggle('is-active', isFullscreen);
    this.fullscreenLabelEl.textContent = isFullscreen ? 'خروج من الملء' : 'ملء الشاشة';
  }

  public setInstallAvailable(available: boolean): void {
    this.installAppBtn.classList.toggle('hidden', !available);
  }

  public toggleVehicleDrawer(): void {
    if (!this.vehDrawerEl) return;
    const willOpen = this.vehDrawerEl.classList.contains('hidden');
    this.vehDrawerEl.classList.toggle('hidden', !willOpen);
    this.vehDrawerBtnEl?.classList.toggle('is-active', willOpen);
  }

  public syncVehicleAccessories(acc: VehicleAccessoryState, elapsedSeconds: number): void {
    const blinkOn = Math.floor(elapsedSeconds * 3.0) % 2 === 0;
    const leftBlink = (acc.blinker === 'left' || acc.blinker === 'hazard') && blinkOn;
    const rightBlink = (acc.blinker === 'right' || acc.blinker === 'hazard') && blinkOn;

    this.indLeftEl?.classList.toggle('is-blink-on', leftBlink);
    this.indRightEl?.classList.toggle('is-blink-on', rightBlink);
    this.indLightsEl?.classList.toggle('is-low', acc.headlights === 'low');
    this.indLightsEl?.classList.toggle('is-high', acc.headlights === 'high');

    if (this.vehLightsLblEl) {
      this.vehLightsLblEl.textContent =
        acc.headlights === 'high'
          ? 'الأنوار: عالي'
          : acc.headlights === 'low'
            ? 'الأنوار: واطي'
            : 'الأنوار: مطفي';
    }
    this.vehLightsBtnEl?.classList.toggle('is-active', acc.headlights !== 'off');
    this.vehHazardBtnEl?.classList.toggle('is-active', acc.blinker === 'hazard');
    this.vehBlinkLBtnEl?.classList.toggle('is-active', acc.blinker === 'left');
    this.vehBlinkRBtnEl?.classList.toggle('is-active', acc.blinker === 'right');
    this.vehHoodBtnEl?.classList.toggle('is-active', acc.hoodOpen);
    this.vehTrunkBtnEl?.classList.toggle('is-active', acc.trunkOpen);
    this.vehDoorFLBtnEl?.classList.toggle('is-active', acc.doorFLOpen);
    this.vehDoorFRBtnEl?.classList.toggle('is-active', acc.doorFROpen);
  }

  public setWeatherToast(msg: string | null): void {
    this.weatherToastMessage = msg;
  }

  public syncWeather(weather: WeatherSnapshot): void {
    if (this.dayPhaseEl) {
      this.dayPhaseEl.textContent = `اليوم ${weather.dayCount} · ${weather.phaseLabelAr}`;
    }
    if (this.tornadoCountdownEl) {
      const tPhase = weather.tornadoPhase;
      const isTornadoLive = tPhase === 'ramp_up' || tPhase === 'active' || tPhase === 'fade_out';
      const isTornadoWarning = tPhase === 'warning';
      this.tornadoCountdownEl.classList.toggle('is-warning', isTornadoWarning);
      this.tornadoCountdownEl.classList.toggle('is-active', isTornadoLive);

      if (isTornadoLive) {
        const rem = Math.max(1, Math.ceil(weather.tornadoSecondsRemaining));
        this.tornadoCountdownEl.textContent = `إعصار · ${rem}ث`;
      } else if (!weather.tornadoConfig.enabled) {
        this.tornadoCountdownEl.textContent = 'إعصار: متوقف';
      } else if (isTornadoWarning) {
        const sec = Math.max(1, Math.ceil(weather.tornadoSecondsUntilImpact));
        this.tornadoCountdownEl.textContent = `إعصار خلال ${sec}ث`;
      } else {
        const totalSec = Math.max(0, Math.ceil(weather.tornadoSecondsUntilImpact));
        const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
        const ss = String(totalSec % 60).padStart(2, '0');
        this.tornadoCountdownEl.textContent = `إعصار: ${mm}:${ss}`;
      }
    }
    if (this.weatherBadgeEl) {
      this.weatherBadgeEl.textContent = weather.weatherLabelAr;
      this.weatherBadgeEl.classList.toggle(
        'is-storm',
        weather.sandstormIntensity > 0.22 || weather.tornadoIntensity > 0.16,
      );
      this.weatherBadgeEl.classList.toggle('is-rain', weather.rainIntensity > 0.22);
    }

    const isTornadoWarning = weather.tornadoPhase === 'warning';
    const isTornadoActive =
      weather.tornadoPhase === 'ramp_up' ||
      weather.tornadoPhase === 'active' ||
      weather.tornadoPhase === 'fade_out' ||
      weather.tornadoIntensity > 0.2;
    const showBanner = isTornadoWarning || isTornadoActive || weather.sandstormIntensity >= 0.28;
    this.sandstormBannerEl?.classList.toggle('hidden', !showBanner);
    this.sandstormBannerEl?.classList.toggle('is-warning', isTornadoWarning && !isTornadoActive);
    this.sandstormBannerEl?.classList.toggle('is-tornado', isTornadoActive);

    if (this.sandstormBannerTextEl && showBanner) {
      if (isTornadoActive) {
        const rem = Math.max(1, Math.ceil(weather.tornadoSecondsRemaining));
        this.sandstormBannerTextEl.textContent =
          weather.preset === 'dust_tornado'
            ? '🌪️ إعصار رملي نشط — رياح جانبية قوية! (الدفرنس والتنسيم يثبّتان المركبة)'
            : `🌪️ إعصار رملي نشط (${rem}ث) — رياح جانبية قوية! شغّل الدفرنس والأنوار`;
      } else if (isTornadoWarning) {
        const sec = Math.max(1, Math.ceil(weather.tornadoSecondsUntilImpact));
        this.sandstormBannerTextEl.textContent = `⚠️ تحذير: إعصار رملي قادم خلال ${sec} ثانية!`;
      } else {
        this.sandstormBannerTextEl.textContent = 'عاصفة غبارية (عجاج) — شغّل الأنوار والفلشر';
      }
    }

    (['auto', 'sun', 'rain', 'night', 'sandstorm', 'dust_tornado'] as const).forEach((presetKey) => {
      this.weatherBtns[presetKey]?.classList.toggle('is-active', weather.preset === presetKey);
    });

    if (this.tornadoFreqBtnEl) {
      const cfg = weather.tornadoConfig;
      this.tornadoFreqBtnEl.textContent = !cfg.enabled
        ? 'التكرار: متوقف'
        : `التكرار: ${Math.round(cfg.intervalSeconds / 60)}د`;
      this.tornadoFreqBtnEl.classList.toggle('is-active', cfg.enabled);
    }
    if (this.tornadoIntensityBtnEl) {
      const s = weather.tornadoConfig.intensityScale;
      const lbl = s < 0.8 ? 'خفيف' : s > 1.2 ? 'قوي' : 'قياسي';
      this.tornadoIntensityBtnEl.textContent = `الشدة: ${lbl}`;
    }
    if (this.tornadoAudioBtnEl) {
      this.tornadoAudioBtnEl.textContent = weather.tornadoConfig.audioEnabled
        ? 'الصوت: يعمل'
        : 'الصوت: صامت';
      this.tornadoAudioBtnEl.classList.toggle('is-active', weather.tornadoConfig.audioEnabled);
    }
  }

  public syncCharacter(id: CharacterId): void {
    (['char_adventurer', 'char_casual', 'char_tactical'] as const).forEach((charId) => {
      this.characterBtns[charId]?.classList.toggle('is-active', charId === id);
    });
  }

  public update(
    state: VehicleState,
    config: VehicleConfig,
    tow?: TowHudState,
    workshop?: WorkshopHudState,
    hunting?: HuntingHudState,
    weapon?: WeaponHudState,
    multiplayer?: MultiplayerHudState,
    horse?: HorseHudState,
  ): void {
    const speedDisplay = Math.round(state.speedKmh);
    this.speedEl.textContent = String(speedDisplay);
    this.gearEl.textContent = state.gear;

    const rpmRounded = Math.round(state.rpm / 10) * 10;
    this.rpmEl.textContent = String(rpmRounded);
    const rpmPct = clamp(((state.rpm - 700) / (6400 - 700)) * 100, 0, 100);
    this.rpmBarEl.style.width = `${rpmPct.toFixed(1)}%`;

    // Tire pressure
    const psiDisplay = Math.round(state.tirePressure);
    this.psiEl.textContent = String(psiDisplay);
    const psiPct = clamp(
      ((state.tirePressure - config.minTirePressure) /
        (config.maxTirePressure - config.minTirePressure)) *
        100,
      0,
      100,
    );
    this.psiBarEl.style.width = `${psiPct.toFixed(1)}%`;
    this.psiWarnEl.classList.toggle('hidden', !state.sidewallWarning);

    // Diff lock (مقفول / مفتوح / مقفل بالكراج للرنج روفر الأساسي) + >= 85% bogging prompt
    const diffAllowed = config.diffLockAllowed;
    this.diffBtnEl.disabled = !diffAllowed;
    this.diffBtnEl.classList.toggle('locked', diffAllowed && state.diffLock);
    this.diffBtnEl.classList.toggle('needs-lock', diffAllowed && state.diffLockTrapped);
    this.diffStateEl.textContent = !diffAllowed
      ? 'مقفل'
      : state.diffLock
        ? 'مقفول'
        : 'مفتوح';
    this.diffHintEl.textContent = !diffAllowed
      ? 'غير متاح · افتحه من الكراج (G)'
      : state.diffLock
        ? state.needsSteerSaw
          ? 'لف يمين ويسار مع الدعس للخروج'
          : 'دفع رباعي مقفول · عزم إخراج عالي'
        : state.diffLockTrapped
          ? 'تغريز شديد! فعّل قفل الدفرنس (L) للخروج'
          : 'دفرنس مفتوح · توجيه سلس';

    // Bogging % (نسبة التغريز)
    const bogPct = Math.round(clamp(state.bogging * 100, 0, 100));
    this.bogEl.textContent = `${bogPct}%`;
    this.bogBarEl.style.width = `${bogPct}%`;

    if (bogPct >= 60) {
      this.bogBarEl.style.backgroundColor = '#ef4444';
      this.bogEl.style.color = '#fca5a5';
    } else if (bogPct >= 28) {
      this.bogBarEl.style.backgroundColor = '#f59e0b';
      this.bogEl.style.color = '#fde68a';
    } else {
      this.bogBarEl.style.backgroundColor = '#f0b454';
      this.bogEl.style.color = '#f7efe2';
    }

    // Flip recovery & deep-bog alerts (diff-lock trap vs steering-saw breakout hint)
    this.flipAlertEl.classList.toggle('hidden', !state.flipped);
    const showTrapBanner = !state.flipped && (state.diffLockTrapped || state.needsSteerSaw);
    this.trapAlertEl.classList.toggle('hidden', !showTrapBanner);
    this.trapAlertEl.classList.toggle('saw-hint', state.needsSteerSaw);
    if (state.diffLockTrapped) {
      this.trapTextEl.innerHTML = config.diffLockAllowed
        ? 'تغريز شديد! فعّل قفل الدفرنس <kbd dir="ltr">L</kbd> للخروج'
        : 'تغريز شديد! افتح قفل الدفرنس من الكراج <kbd dir="ltr">G</kbd> أو اضغط <kbd dir="ltr">R</kbd>';
    } else if (state.needsSteerSaw) {
      this.trapTextEl.innerHTML =
        'لف يمين ويسار <kbd dir="ltr">A</kbd>/<kbd dir="ltr">D</kbd> مع الدعس للخروج من التغريز!';
    }
    this.recoverBtn.classList.toggle('urgent', state.flipped);

    // Rescue, Economy (SAR) & On-Foot Controls HUD
    if (tow) {
      this.cashEl.textContent = `${tow.cashSar} ريال`;
      this.rescueCountEl.textContent = String(tow.rescueCount);

      const combinedToast =
        this.weatherToastMessage ??
        multiplayer?.toastMessage ??
        tow.toastMessage ??
        hunting?.toastMessage ??
        null;
      const hasToast = combinedToast !== null;
      this.rescueToastEl.classList.toggle('hidden', !hasToast);
      if (combinedToast) {
        this.rescueToastTextEl.textContent = combinedToast;
      }

      // Workshop & "بيع الصيد" Kiosk proximity banner
      const inKiosk = Boolean(workshop?.inHuntingShopZone);
      const showWorkshopWarning = Boolean(
        workshop?.showGoToWorkshopHint && !workshop.inWorkshopBay && !inKiosk,
      );
      const showInsideWorkshopPrompt = Boolean(
        (workshop?.inWorkshopBay || inKiosk) &&
          !state.flipped &&
          !showTrapBanner &&
          !hasToast &&
          !tow.isTowAttached,
      );
      const showWorkshopBanner =
        !state.flipped && !hasToast && (showWorkshopWarning || showInsideWorkshopPrompt);

      this.workshopBannerEl.classList.toggle('hidden', !showWorkshopBanner);
      this.workshopBannerEl.classList.toggle('in-bay', Boolean(workshop?.inWorkshopBay || inKiosk));
      this.garageBtn.classList.toggle('in-workshop', Boolean(workshop?.inWorkshopBay || inKiosk));

      if (showWorkshopBanner && workshop) {
        const wDeg = -(workshop.relativeAngleRad * 180) / Math.PI;
        this.workshopArrowEl.style.transform = `rotate(${wDeg.toFixed(1)}deg)`;
        this.workshopArrowEl.classList.toggle('hidden', workshop.inWorkshopBay || inKiosk);
        this.workshopDistEl.classList.toggle('hidden', workshop.inWorkshopBay || inKiosk);
        this.workshopDistEl.textContent = `${workshop.distanceM} م`;
        this.workshopTextEl.textContent = inKiosk
          ? 'كشك بيع الصيد — اضغط G أو E لبيع الصيد وتطوير الأسلحة والذخيرة'
          : workshop.inWorkshopBay
            ? 'داخل ورشة الكراج — اضغط G لفتح الكراج وتبديل المركبة'
            : 'توجه إلى مبنى الورشة لتغيير السيارة أو التعديل';
      }

      const hasHigherAlert = state.flipped || showTrapBanner || hasToast || showWorkshopBanner;
      const showDistress = !hasHigherAlert && tow.hasStrandedBot;
      this.distressBannerEl.classList.toggle('hidden', !showDistress);

      this.distressBannerEl.classList.toggle('mission-flat', tow.nearestMissionType === 'flat_tire');
      this.distressBannerEl.classList.toggle('mission-fuel', tow.nearestMissionType === 'empty_fuel');

      if (showDistress) {
        const arrowDeg = -(tow.strandedRelativeAngleRad * 180) / Math.PI;
        this.distressArrowEl.style.transform = `rotate(${arrowDeg.toFixed(1)}deg)`;
        this.distressDistEl.textContent = `${tow.strandedDistanceM} م`;

        if (tow.isTowAttached) {
          this.distressTextEl.textContent = 'الواير مربوط — اسحب المركبة للخارج!';
        } else if (tow.canServiceOnFoot && tow.serviceMissionType === 'flat_tire') {
          this.distressTextEl.textContent = tow.isServicing
            ? 'جاري نفخ الكفر...'
            : 'اضغط مع الاستمرار على E لنفخ الكفر';
        } else if (tow.canServiceOnFoot && tow.serviceMissionType === 'empty_fuel') {
          this.distressTextEl.textContent = tow.isServicing
            ? 'جاري تعبئة البنزين...'
            : 'اضغط مع الاستمرار على E لتعبئة البنزين';
        } else if (tow.nearestMissionType === 'flat_tire') {
          this.distressTextEl.textContent =
            !tow.onFootActive && tow.strandedDistanceM <= 13
              ? 'توقف واضغط V للنزول ونفخ الكفر'
              : 'سيارة كفرها منسم — انزل وانفخ الكفر';
        } else if (tow.nearestMissionType === 'empty_fuel') {
          this.distressTextEl.textContent =
            !tow.onFootActive && tow.strandedDistanceM <= 13
              ? 'توقف واضغط V للنزول وتعبئة البنزين'
              : 'سيارة مقطوعة بنزين — انزل وعبّئها';
        } else if (tow.canAttachTow) {
          this.distressTextEl.textContent = 'قريب من السيارة المغرزة — اضغط T لربط الواير';
        } else if (tow.nearestMissionType === 'stuck_sand' && !tow.hasWinch && tow.strandedDistanceM <= 14) {
          this.distressTextEl.textContent = 'يلزم تركيب ونش سحب من الكراج (G) لسحب هذه السيارة';
        } else {
          this.distressTextEl.textContent = 'يوجد سيارة مغرزة — اتجه لإنقاذها';
        }
      }

      // On-foot exit/enter button ("نزول" / "ركوب")
      this.onFootBtnEl.disabled = !tow.canToggleOnFoot;
      this.onFootBtnEl.classList.toggle('on-foot-active', tow.onFootActive);
      this.onFootLabelEl.textContent = tow.onFootActive ? 'ركوب' : 'نزول';

      // Contextual primary rescue button: Tow ("ربط الواير"/"فك الواير") OR On-Foot Repair ("نفخ الكفر"/"تعبئة بنزين")
      if (tow.onFootActive) {
        this.towBtnEl.disabled = !tow.canServiceOnFoot;
        this.towBtnEl.classList.toggle('active-tow', tow.isServicing);
        this.towBtnEl.classList.toggle('ready-tow', tow.canServiceOnFoot && !tow.isServicing);
        this.towKeyEl.textContent = 'E';
        if (tow.serviceMissionType === 'flat_tire') {
          this.towLabelEl.textContent = tow.isServicing ? 'جاري النفخ...' : 'نفخ الكفر';
        } else if (tow.serviceMissionType === 'empty_fuel') {
          this.towLabelEl.textContent = tow.isServicing ? 'جاري التعبئة...' : 'تعبئة بنزين';
        } else if (workshop?.canAdjustOwnTiresOnFoot) {
          this.towKeyEl.textContent = 'E/Q';
          this.towLabelEl.textContent = 'تنسيم / نفخ كفرك';
        } else {
          this.towLabelEl.textContent = 'اقترب للإصلاح';
        }
      } else {
        this.towBtnEl.disabled = !tow.isTowAttached && !tow.canAttachTow;
        this.towBtnEl.classList.toggle('active-tow', tow.isTowAttached);
        this.towBtnEl.classList.toggle('ready-tow', !tow.isTowAttached && tow.canAttachTow);
        this.towKeyEl.textContent = 'T';
        this.towLabelEl.textContent = tow.isTowAttached
          ? 'فك الواير'
          : !tow.hasWinch
            ? 'يلزم ونش (G)'
            : 'ربط الواير';
      }

      const showProgress = tow.isTowAttached || (tow.canServiceOnFoot && tow.actionProgress > 0);
      this.towProgressWrapEl.classList.toggle('hidden', !showProgress);
      if (showProgress) {
        this.towProgressBarEl.style.width = `${Math.round(tow.actionProgress * 100)}%`;
      }
    }

    // On-foot Hunting Weapons, Fullscreen Optical Scope Reticle & Trunk Bar (hidden while riding a horse)
    const isHorseMounted = Boolean(horse?.mounted);
    const isOnFoot = Boolean(workshop?.onFootActive ?? tow?.onFootActive) && !isHorseMounted;
    const showHuntingBar = Boolean(isOnFoot && weapon);
    const showScopeOverlay = Boolean(isOnFoot && weapon?.scoped);

    this.huntingBarEl.classList.toggle('hidden', !showHuntingBar);
    this.scopeOverlayEl.classList.toggle('hidden', !showScopeOverlay);
    this.scopeOverlayEl.hidden = !showScopeOverlay;
    this.scopeOverlayEl.style.display = showScopeOverlay ? 'flex' : 'none';

    this.footCrosshairEl.classList.toggle('hidden', !Boolean(showHuntingBar && !showScopeOverlay));
    this.footCrosshairEl.classList.toggle('hit', Boolean(weapon && weapon.hitMarkerTimer > 0));

    if (showHuntingBar && weapon) {
      this.wpnBtns.shotgun.classList.toggle('active', weapon.activeWeapon === 'shotgun');
      this.wpnBtns.air_rifle.classList.toggle('active', weapon.activeWeapon === 'air_rifle');
      this.wpnBtns.pistol.classList.toggle('active', weapon.activeWeapon === 'pistol');

      this.ammoMagEl.textContent = weapon.reloading ? '...' : String(weapon.ammoInMag);
      this.ammoResEl.textContent = String(weapon.ammoReserve);
      this.scopeBtnEl.disabled = !weapon.supportsScope;
      this.scopeBtnEl.classList.toggle('locked', weapon.scoped);
      this.scopeZoomBadgeEl.textContent = `منظار ${weapon.scopeZoom.toFixed(1)}×`;

      if (hunting) {
        this.carryStatusEl.textContent = `معك: ${hunting.carriedWeight}/${hunting.carriedCapacity}`;
        this.trunkStatusEl.textContent = `الشنطة: ${hunting.trunkWeight}/${hunting.trunkCapacity}`;

        const hasAction =
          hunting.canLoadTrunk || hunting.canHarvest || hunting.canCaptureLivePigeon;
        this.huntingInteractBtnEl.classList.toggle('hidden', !hasAction);
        if (hasAction) {
          this.huntingInteractLabelEl.textContent = hunting.harvestLabel;
          this.huntingInteractBtnEl.classList.toggle('ready-tow', !hunting.trunkFullWarning);
        }
      } else {
        this.huntingInteractBtnEl.classList.add('hidden');
      }
    }

    // Stable Landmark Compass & Horseback Telemetry HUD
    if (horse) {
      if (this.stableDistEl) {
        this.stableDistEl.textContent = `${horse.stableDistanceM} م`;
      }
      if (this.stableArrowEl) {
        const deg = (-horse.stableRelativeAngleRad * 180) / Math.PI;
        this.stableArrowEl.style.transform = `rotate(${deg.toFixed(1)}deg)`;
      }
      if (this.horseHudEl) {
        this.horseHudEl.classList.toggle('hidden', !horse.mounted);
        if (horse.mounted) {
          if (this.horseNameEl) this.horseNameEl.textContent = horse.mountedHorseNameAr;
          if (this.horseGaitEl) {
            this.horseGaitEl.textContent =
              horse.gait === 'gallop'
                ? 'عدو سريع'
                : horse.gait === 'trot'
                  ? 'خبب'
                  : horse.gait === 'walk'
                    ? 'مشي'
                    : 'وقوف';
          }
          if (this.horseSpeedEl) {
            this.horseSpeedEl.textContent = `${Math.round(horse.speedKmh)} كم/س`;
          }
          if (this.horseStaminaBarEl) {
            this.horseStaminaBarEl.style.width = `${Math.round(clamp(horse.stamina, 0, 1) * 100)}%`;
          }
        }
      }
      if (horse.toastMessage && !tow?.toastMessage && !hunting?.toastMessage && !multiplayer?.toastMessage) {
        this.rescueToastEl.classList.remove('hidden');
        this.rescueToastTextEl.textContent = horse.toastMessage;
      }
    }

    // Online Co-op Multiplayer status button & shared ride / horse mount prompt banner
    if (multiplayer && this.mpBtnEl && this.mpLabelEl) {
      this.mpBtnEl.classList.toggle('is-online', multiplayer.connected);
      this.mpLabelEl.textContent = multiplayer.connected
        ? `أونلاين · ${multiplayer.players.length}/4 (${multiplayer.roomCode})`
        : 'أونلاين (4 لاعبين)';
    }

    const isPassenger = multiplayer?.localMode === 'passenger';
    const offer = multiplayer?.nearbyRideOffer ?? null;
    const hasHorseMountPrompt =
      Boolean(horse && !horse.mounted && isOnFoot && horse.nearbyHorseId && !horse.nearbyHorseOccupiedByRemote);
    const showRideBanner = isPassenger || Boolean(offer) || isHorseMounted || hasHorseMountPrompt;
    this.rideOfferBannerEl?.classList.toggle('hidden', !showRideBanner);
    if (isHorseMounted && horse && this.rideOfferTextEl) {
      this.rideBannerAction = 'horse';
      this.rideOfferTextEl.textContent = `راكب ${horse.mountedHorseNameAr} — نزول`;
    } else if (isPassenger && this.rideOfferTextEl) {
      this.rideBannerAction = 'passenger';
      this.rideOfferTextEl.textContent = `راكب مع ${multiplayer?.ridingDriverName ?? 'السائق'} — نزول`;
    } else if (hasHorseMountPrompt && horse && this.rideOfferTextEl) {
      this.rideBannerAction = 'horse';
      this.rideOfferTextEl.textContent = `ركوب الخيل (${horse.nearbyHorseNameAr})`;
    } else if (offer && this.rideOfferTextEl) {
      this.rideBannerAction = 'passenger';
      this.rideOfferTextEl.textContent = `اركب مع ${offer.driverName} (${offer.vehicleNameAr})`;
    }

    // Sync dedicated mobile touch deck labels & active states
    if (this.touchPrimaryBtnEl) {
      this.touchPrimaryBtnEl.textContent = isHorseMounted ? 'عدو سريع' : isOnFoot ? 'إطلاق' : 'فرامل';
    }
    if (this.touchOnFootBtnEl) {
      this.touchOnFootBtnEl.textContent = isHorseMounted
        ? 'نزول'
        : hasHorseMountPrompt
          ? 'ركوب الخيل'
          : isOnFoot
            ? 'ركوب'
            : 'نزول';
      this.touchOnFootBtnEl.classList.toggle('is-active', isOnFoot || isHorseMounted);
    }
    if (this.touchScopeBtnEl) {
      this.touchScopeBtnEl.classList.toggle('hidden', !isOnFoot);
      this.touchScopeBtnEl.classList.toggle('is-active', Boolean(weapon?.scoped));
    }
    if (this.touchWeaponsRowEl) {
      this.touchWeaponsRowEl.classList.toggle('hidden', !isOnFoot);
    }
    if (weapon) {
      this.touchWpnBtns.shotgun?.classList.toggle('active', weapon.activeWeapon === 'shotgun');
      this.touchWpnBtns.air_rifle?.classList.toggle('active', weapon.activeWeapon === 'air_rifle');
      this.touchWpnBtns.pistol?.classList.toggle('active', weapon.activeWeapon === 'pistol');
    }
    if (this.touchDiffBtnEl) {
      this.touchDiffBtnEl.classList.toggle('is-active', Boolean(config.diffLockAllowed && state.diffLock));
    }
    if (this.touchMpBtnEl && multiplayer) {
      this.touchMpBtnEl.classList.toggle('is-online', multiplayer.connected);
      this.touchMpBtnEl.textContent = multiplayer.connected
        ? `أونلاين ${multiplayer.players.length}/4`
        : 'أونلاين';
    }
  }

  public dispose(): void {
    this.airDownBtn.removeEventListener('click', this.onAirDownClick);
    this.airUpBtn.removeEventListener('click', this.onAirUpClick);
    this.diffBtnEl.removeEventListener('click', this.onDiffClick);
    this.towBtnEl.removeEventListener('click', this.onTowClick);
    this.onFootBtnEl.removeEventListener('click', this.onFootClick);
    this.garageBtn.removeEventListener('click', this.onGarageClick);
    this.recoverBtn.removeEventListener('click', this.onRecoverClick);
    this.fullscreenBtn.removeEventListener('click', this.onFullscreenClick);
    this.installAppBtn.removeEventListener('click', this.onInstallAppClick);
  }
}
