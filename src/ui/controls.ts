import type { HorseRideInput } from '../game/horses.ts';
import type { WeaponId } from '../lib/progression.ts';
import type { VehicleInput } from '../lib/vehiclePhysics.ts';
import type { OnFootInput } from '../scene/playerOnFoot.ts';

export interface ControlCallbacks {
  onAirPressureDelta(deltaPsi: number): void;
  onToggleDiffLock(): void;
  onToggleTow(): void;
  onToggleOnFoot(): void;
  onToggleGarage(): void;
  onCloseModals(): void;
  onRecoverUpright(): void;
  onReset(): void;
  onCycleCamera(): void;
  onToggleFullscreen(): void;
  onSelectWeapon(id: WeaponId): void;
  onToggleScope(): void;
  onFireWeapon(): void;
  onReloadWeapon(): void;
  onHuntingInteract(): void;
  onInteractKiosk(): boolean;
  onOpenMultiplayer(): void;
  onToggleVehicleDrawer?(): void;
  onCycleHeadlights?(): void;
  onToggleBlinker?(mode: 'left' | 'right' | 'hazard'): void;
  onTogglePanel?(panel: 'hood' | 'trunk' | 'doorFL' | 'doorFR'): void;
  isOnFoot(): boolean;
  canAdjustOwnTiresOnFoot(): boolean;
  isModalOpen(): boolean;
}

type TouchHoldAction =
  | 'forward'
  | 'backward'
  | 'left'
  | 'right'
  | 'primary_action'
  | 'airdown'
  | 'airup';

type TouchTapAction =
  | 'onfoot'
  | 'scope'
  | 'weapon_1'
  | 'weapon_2'
  | 'weapon_3'
  | 'tow'
  | 'difflock'
  | 'hunting_interact'
  | 'garage'
  | 'multiplayer';

/**
 * Detects actual touch/mobile devices via coarse-pointer + no-hover / touch capability
 * (never triggers on narrow desktop or PWA windows with mouse/trackpad).
 */
export function isTouchMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const noHover =
    typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches;
  const hasTouchCapability =
    (typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0) ||
    'ontouchstart' in window;
  return (coarsePointer && noHover) || (coarsePointer && hasTouchCapability);
}

/**
 * Unified keyboard + dedicated multi-touch mobile input controller.
 * Supports simultaneous multi-touch (e.g. left D-pad steering + gas/brake or aiming + firing).
 */
export class InputController {
  private readonly keys = new Set<string>();
  private readonly callbacks: ControlCallbacks;

  // Multi-touch state keyed by Touch.identifier (and mouse/pen pointerId for mobile emulation)
  private readonly activeTouches = new Map<number, { action: TouchHoldAction; el: HTMLElement }>();
  private readonly activePointers = new Map<number, { action: TouchHoldAction; el: HTMLElement }>();
  private readonly touchRootEl: HTMLElement | null;
  private readonly coarseMql: MediaQueryList | null;
  private readonly hoverMql: MediaQueryList | null;

  constructor(callbacks: ControlCallbacks) {
    this.callbacks = callbacks;
    this.touchRootEl =
      typeof document !== 'undefined' ? document.getElementById('mobile-touch-controls') : null;
    this.coarseMql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(pointer: coarse)')
        : null;
    this.hoverMql =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(hover: none)')
        : null;

    this.syncTouchDeviceVisibility();
    this.coarseMql?.addEventListener?.('change', this.syncTouchDeviceVisibility);
    this.hoverMql?.addEventListener?.('change', this.syncTouchDeviceVisibility);

    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);

    if (this.touchRootEl) {
      this.touchRootEl.addEventListener('touchstart', this.handleTouchStart, { passive: false });
      this.touchRootEl.addEventListener('touchmove', this.handleTouchMove, { passive: false });
      this.touchRootEl.addEventListener('touchend', this.handleTouchEnd, { passive: false });
      this.touchRootEl.addEventListener('touchcancel', this.handleTouchEnd, { passive: false });
      this.touchRootEl.addEventListener('pointerdown', this.handlePointerDown);
      window.addEventListener('pointerup', this.handlePointerUp);
      window.addEventListener('pointercancel', this.handlePointerUp);
    }
  }

  private readonly syncTouchDeviceVisibility = (): void => {
    const isTouch = isTouchMobileDevice();
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('is-touch-device', isTouch);
    }
    if (this.touchRootEl) {
      this.touchRootEl.hidden = !isTouch;
      this.touchRootEl.setAttribute('aria-hidden', String(!isTouch));
      if (!isTouch) {
        this.activeTouches.clear();
        this.activePointers.clear();
        this.syncPressedClasses();
      }
    }
  };

  private hasTouchHold(action: TouchHoldAction): boolean {
    for (const entry of this.activeTouches.values()) {
      if (entry.action === action) return true;
    }
    for (const entry of this.activePointers.values()) {
      if (entry.action === action) return true;
    }
    return false;
  }

  private syncPressedClasses(): void {
    if (!this.touchRootEl) return;
    const activeEls = new Set<HTMLElement>();
    for (const entry of this.activeTouches.values()) activeEls.add(entry.el);
    for (const entry of this.activePointers.values()) activeEls.add(entry.el);
    const holdBtns = this.touchRootEl.querySelectorAll<HTMLElement>('[data-touch-hold]');
    holdBtns.forEach((btn) => {
      btn.classList.toggle('is-pressed', activeEls.has(btn));
    });
  }

  private triggerHoldInitialPress(action: TouchHoldAction): void {
    if (this.callbacks.isModalOpen()) return;
    if (action === 'primary_action' && this.callbacks.isOnFoot()) {
      this.callbacks.onFireWeapon();
    } else if (action === 'airdown') {
      this.callbacks.onAirPressureDelta(-2.5);
    } else if (action === 'airup') {
      this.callbacks.onAirPressureDelta(2.5);
    }
  }

  private triggerTapAction(action: TouchTapAction): void {
    if (action === 'garage') {
      this.callbacks.onToggleGarage();
      return;
    }
    if (action === 'multiplayer') {
      this.callbacks.onOpenMultiplayer();
      return;
    }
    if (this.callbacks.isModalOpen()) return;

    switch (action) {
      case 'onfoot':
        this.callbacks.onToggleOnFoot();
        break;
      case 'scope':
        if (this.callbacks.isOnFoot()) {
          this.callbacks.onToggleScope();
        }
        break;
      case 'weapon_1':
        if (this.callbacks.isOnFoot()) this.callbacks.onSelectWeapon('shotgun');
        break;
      case 'weapon_2':
        if (this.callbacks.isOnFoot()) this.callbacks.onSelectWeapon('air_rifle');
        break;
      case 'weapon_3':
        if (this.callbacks.isOnFoot()) this.callbacks.onSelectWeapon('pistol');
        break;
      case 'tow':
        this.callbacks.onToggleTow();
        break;
      case 'difflock':
        if (!this.callbacks.isOnFoot()) this.callbacks.onToggleDiffLock();
        break;
      case 'hunting_interact':
        if (this.callbacks.isOnFoot()) {
          if (!this.callbacks.onInteractKiosk()) {
            this.callbacks.onHuntingInteract();
          }
        } else {
          this.callbacks.onInteractKiosk();
        }
        break;
    }
  }

  private readonly handleTouchStart = (e: TouchEvent): void => {
    let handled = false;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const touch = e.changedTouches[i];
      const target = document.elementFromPoint(touch.clientX, touch.clientY) as HTMLElement | null;
      const holdBtn = target?.closest<HTMLElement>('[data-touch-hold]');
      if (holdBtn) {
        const action = holdBtn.dataset.touchHold as TouchHoldAction;
        this.activeTouches.set(touch.identifier, { action, el: holdBtn });
        this.triggerHoldInitialPress(action);
        handled = true;
        continue;
      }
      const tapBtn = target?.closest<HTMLElement>('[data-touch-tap]');
      if (tapBtn) {
        const action = tapBtn.dataset.touchTap as TouchTapAction;
        tapBtn.classList.add('is-pressed');
        window.setTimeout(() => tapBtn.classList.remove('is-pressed'), 130);
        this.triggerTapAction(action);
        handled = true;
      }
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      this.syncPressedClasses();
    }
  };

  private readonly handleTouchMove = (e: TouchEvent): void => {
    let handled = false;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const touch = e.changedTouches[i];
      if (!this.activeTouches.has(touch.identifier)) continue;
      handled = true;
      const under = document.elementFromPoint(touch.clientX, touch.clientY) as HTMLElement | null;
      const holdBtn = under?.closest<HTMLElement>('[data-touch-hold]');
      if (holdBtn) {
        const nextAction = holdBtn.dataset.touchHold as TouchHoldAction;
        const prev = this.activeTouches.get(touch.identifier);
        // Allow smooth thumb sliding across D-pad directional buttons
        if (
          prev &&
          prev.action !== nextAction &&
          (nextAction === 'forward' ||
            nextAction === 'backward' ||
            nextAction === 'left' ||
            nextAction === 'right')
        ) {
          this.activeTouches.set(touch.identifier, { action: nextAction, el: holdBtn });
        }
      }
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      this.syncPressedClasses();
    }
  };

  private readonly handleTouchEnd = (e: TouchEvent): void => {
    let handled = false;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const id = e.changedTouches[i].identifier;
      if (this.activeTouches.delete(id)) {
        handled = true;
      }
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
      this.syncPressedClasses();
    }
  };

  private readonly handlePointerDown = (e: PointerEvent): void => {
    // Touch events are handled with full multi-touch fidelity by handleTouchStart above
    if (e.pointerType === 'touch') return;
    const target = e.target as HTMLElement | null;
    const holdBtn = target?.closest<HTMLElement>('[data-touch-hold]');
    if (holdBtn) {
      e.preventDefault();
      e.stopPropagation();
      const action = holdBtn.dataset.touchHold as TouchHoldAction;
      this.activePointers.set(e.pointerId, { action, el: holdBtn });
      this.triggerHoldInitialPress(action);
      this.syncPressedClasses();
      return;
    }
    const tapBtn = target?.closest<HTMLElement>('[data-touch-tap]');
    if (tapBtn) {
      e.preventDefault();
      e.stopPropagation();
      const action = tapBtn.dataset.touchTap as TouchTapAction;
      tapBtn.classList.add('is-pressed');
      window.setTimeout(() => tapBtn.classList.remove('is-pressed'), 130);
      this.triggerTapAction(action);
    }
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (this.activePointers.delete(e.pointerId)) {
      this.syncPressedClasses();
    }
  };

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    const code = e.code;

    // Allow typing freely inside Garage plate inputs without triggering game hotkeys
    const activeEl = e.target as HTMLElement | null;
    if (
      activeEl &&
      (activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.isContentEditable)
    ) {
      if (code === 'Escape' && this.callbacks.isModalOpen()) {
        this.callbacks.onCloseModals();
      }
      return;
    }

    // Prevent page scrolling on arrows / space
    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      e.preventDefault();
    }

    const isFirstPress = !this.keys.has(code);
    this.keys.add(code);

    if (isFirstPress) {
      if (code === 'F11' || (code === 'KeyF' && e.shiftKey)) {
        e.preventDefault();
        this.callbacks.onToggleFullscreen();
        return;
      }
      if (code === 'KeyG') {
        this.callbacks.onToggleGarage();
        return;
      }
      if (code === 'Escape' && this.callbacks.isModalOpen()) {
        this.callbacks.onCloseModals();
        return;
      }
      if (this.callbacks.isModalOpen()) {
        return;
      }

      if (code === 'KeyV') {
        this.callbacks.onToggleOnFoot();
      } else if (code === 'KeyL' && !this.callbacks.isOnFoot()) {
        this.callbacks.onToggleDiffLock();
      } else if (code === 'KeyT') {
        this.callbacks.onToggleTow();
      } else if (code === 'KeyF' && !e.shiftKey && !this.callbacks.isOnFoot()) {
        this.callbacks.onRecoverUpright();
      } else if (code === 'KeyR') {
        if (this.callbacks.isOnFoot()) {
          this.callbacks.onReloadWeapon();
        } else {
          this.callbacks.onReset();
        }
      } else if (code === 'KeyC') {
        this.callbacks.onCycleCamera();
      } else if (code === 'KeyK') {
        this.callbacks.onToggleVehicleDrawer?.();
      } else if (code === 'KeyN') {
        this.callbacks.onCycleHeadlights?.();
      } else if (code === 'BracketLeft') {
        this.callbacks.onToggleBlinker?.('left');
      } else if (code === 'BracketRight') {
        this.callbacks.onToggleBlinker?.('right');
      } else if (code === 'KeyB') {
        this.callbacks.onToggleBlinker?.('hazard');
      } else if (code === 'KeyO') {
        this.callbacks.onTogglePanel?.('hood');
      } else if (code === 'KeyP') {
        this.callbacks.onTogglePanel?.('trunk');
      } else if (code === 'KeyU') {
        this.callbacks.onTogglePanel?.('doorFL');
      } else if (code === 'KeyI') {
        this.callbacks.onTogglePanel?.('doorFR');
      } else if (code === 'Digit1' && this.callbacks.isOnFoot()) {
        this.callbacks.onSelectWeapon('shotgun');
      } else if (code === 'Digit2' && this.callbacks.isOnFoot()) {
        this.callbacks.onSelectWeapon('air_rifle');
      } else if (code === 'Digit3' && this.callbacks.isOnFoot()) {
        this.callbacks.onSelectWeapon('pistol');
      } else if (code === 'KeyZ' && this.callbacks.isOnFoot()) {
        this.callbacks.onToggleScope();
      } else if (code === 'Space' && this.callbacks.isOnFoot()) {
        this.callbacks.onFireWeapon();
      } else if ((code === 'KeyH' || code === 'KeyX') && this.callbacks.isOnFoot()) {
        this.callbacks.onHuntingInteract();
      } else if (code === 'KeyQ') {
        if (!this.callbacks.isOnFoot()) {
          this.callbacks.onAirPressureDelta(-2.5);
        } else if (this.callbacks.canAdjustOwnTiresOnFoot()) {
          // On-foot near own tires: Q inflates tire pressure
          this.callbacks.onAirPressureDelta(2.5);
        }
      } else if (code === 'KeyE') {
        if (!this.callbacks.isOnFoot()) {
          if (!this.callbacks.onInteractKiosk()) {
            this.callbacks.onAirPressureDelta(2.5);
          }
        } else if (this.callbacks.canAdjustOwnTiresOnFoot()) {
          // On-foot near own tires: E airs down tire pressure (strictly separated from V entry)
          this.callbacks.onAirPressureDelta(-2.5);
        } else {
          this.callbacks.onInteractKiosk();
        }
      }
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly handleBlur = (): void => {
    this.keys.clear();
    this.activeTouches.clear();
    this.activePointers.clear();
    this.syncPressedClasses();
  };

  /**
   * Call once per frame to support smooth continuous air-down/air-up when holding Q/E or touch pills
   * (in-vehicle: Q air down / E inflate; on-foot near own tires: E air down / Q inflate).
   */
  public updateContinuous(dt: number): void {
    if (this.callbacks.isModalOpen()) return;

    const rate = 11.0; // PSI per second while held
    const touchDown = this.hasTouchHold('airdown');
    const touchUp = this.hasTouchHold('airup');
    if (touchDown && !touchUp) {
      this.callbacks.onAirPressureDelta(-rate * dt);
      return;
    }
    if (touchUp && !touchDown) {
      this.callbacks.onAirPressureDelta(rate * dt);
      return;
    }

    if (!this.callbacks.isOnFoot()) {
      if (this.keys.has('KeyQ') && !this.keys.has('KeyE')) {
        this.callbacks.onAirPressureDelta(-rate * dt);
      } else if (this.keys.has('KeyE') && !this.keys.has('KeyQ')) {
        this.callbacks.onAirPressureDelta(rate * dt);
      }
      return;
    }

    if (this.callbacks.canAdjustOwnTiresOnFoot()) {
      if (this.keys.has('KeyE') && !this.keys.has('KeyQ')) {
        this.callbacks.onAirPressureDelta(-rate * dt);
      } else if (this.keys.has('KeyQ') && !this.keys.has('KeyE')) {
        this.callbacks.onAirPressureDelta(rate * dt);
      }
    }
  }

  public isInteractHeld(): boolean {
    return this.keys.has('KeyE') || this.hasTouchHold('airup');
  }

  public getOnFootInput(): OnFootInput {
    const fwd = this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.hasTouchHold('forward') ? 1 : 0;
    const back = this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.hasTouchHold('backward') ? 1 : 0;
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.hasTouchHold('left') ? 1 : 0;
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.hasTouchHold('right') ? 1 : 0;
    const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    return {
      moveZ: fwd - back,
      moveX: right - left, // +1 right (D/ArrowRight), -1 left (A/ArrowLeft)
      sprint,
    };
  }

  public getHorseInput(): HorseRideInput {
    const fwd =
      this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.hasTouchHold('forward') ? 1 : 0;
    const back =
      this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.hasTouchHold('backward') ? 1 : 0;
    const left =
      this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.hasTouchHold('left') ? 1 : 0;
    const right =
      this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.hasTouchHold('right') ? 1 : 0;
    const sprint =
      this.keys.has('ShiftLeft') ||
      this.keys.has('ShiftRight') ||
      this.keys.has('Space') ||
      this.hasTouchHold('primary_action');

    return {
      moveZ: fwd - back,
      steer: left - right, // +1 steer left, -1 steer right
      sprint,
    };
  }

  public getVehicleInput(): VehicleInput {
    const throttle =
      this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.hasTouchHold('forward') ? 1 : 0;
    const reverse =
      this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.hasTouchHold('backward') ? 1 : 0;
    const left =
      this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.hasTouchHold('left') ? 1 : 0;
    const right =
      this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.hasTouchHold('right') ? 1 : 0;
    const brake = this.keys.has('Space') || this.hasTouchHold('primary_action');
    const digging = throttle > 0 && reverse > 0;

    return {
      throttle,
      reverse,
      steer: left - right, // +1 left, -1 right
      brake,
      digging,
    };
  }

  public dispose(): void {
    this.coarseMql?.removeEventListener?.('change', this.syncTouchDeviceVisibility);
    this.hoverMql?.removeEventListener?.('change', this.syncTouchDeviceVisibility);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    if (this.touchRootEl) {
      this.touchRootEl.removeEventListener('touchstart', this.handleTouchStart);
      this.touchRootEl.removeEventListener('touchmove', this.handleTouchMove);
      this.touchRootEl.removeEventListener('touchend', this.handleTouchEnd);
      this.touchRootEl.removeEventListener('touchcancel', this.handleTouchEnd);
      this.touchRootEl.removeEventListener('pointerdown', this.handlePointerDown);
      window.removeEventListener('pointerup', this.handlePointerUp);
      window.removeEventListener('pointercancel', this.handlePointerUp);
    }
  }
}
