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
  isOnFoot(): boolean;
  canAdjustOwnTiresOnFoot(): boolean;
  isModalOpen(): boolean;
}

/**
 * Keyboard input handler for driving, braking, tire pressure (Q/E), diff lock (L),
 * reset (R), and camera preset cycling (C).
 */
export class InputController {
  private readonly keys = new Set<string>();
  private readonly callbacks: ControlCallbacks;

  constructor(callbacks: ControlCallbacks) {
    this.callbacks = callbacks;
    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
  }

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
  };

  /**
   * Call once per frame to support smooth continuous air-down/air-up when holding Q/E
   * (in-vehicle: Q air down / E inflate; on-foot near own tires: E air down / Q inflate).
   */
  public updateContinuous(dt: number): void {
    if (this.callbacks.isModalOpen()) return;

    const rate = 11.0; // PSI per second while held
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
    return this.keys.has('KeyE');
  }

  public getOnFootInput(): OnFootInput {
    const fwd = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    const back = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
    return {
      moveZ: fwd - back,
      moveX: right - left, // +1 right (D/ArrowRight), -1 left (A/ArrowLeft)
    };
  }

  public getVehicleInput(): VehicleInput {
    const throttle = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    const reverse = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
    const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
    const right = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
    const brake = this.keys.has('Space');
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
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
  }
}
