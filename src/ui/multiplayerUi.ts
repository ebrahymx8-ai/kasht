import {
  MAX_ROOM_PLAYERS,
  type MultiplayerHudState,
  type MultiplayerManager,
} from '../game/multiplayer.ts';
import { getVehicleSpec } from '../lib/vehicles.ts';

/**
 * Compact Arabic RTL modal for Online Co-op Rooms (Max 4 players, Create / Join / Leave,
 * Copy room code, Active player roster with Host badge, and Shared Room Wallet readout).
 */
export class MultiplayerModalController {
  private readonly modalEl: HTMLElement;
  private readonly closeBtnEl: HTMLButtonElement;
  private readonly statusEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly manager: MultiplayerManager;

  private isOpenState = false;
  private lastHud: MultiplayerHudState | null = null;
  private noticeText = '';
  private noticeIsError = false;

  constructor(manager: MultiplayerManager) {
    this.manager = manager;
    this.modalEl = document.getElementById('multiplayer-modal')!;
    this.closeBtnEl = document.getElementById('btn-mp-close') as HTMLButtonElement;
    this.statusEl = document.getElementById('mp-status-pill')!;
    this.bodyEl = document.getElementById('mp-modal-body')!;

    if (!this.modalEl || !this.closeBtnEl || !this.statusEl || !this.bodyEl) {
      throw new Error('Missing multiplayer modal DOM elements in index.html');
    }

    this.modalEl.hidden = true;
    this.modalEl.setAttribute('aria-hidden', 'true');

    this.modalEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target === this.modalEl || target.closest('#btn-mp-close')) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (this.isOpenState && e.code === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });

    this.manager.setStateChangeListener(() => {
      if (this.isOpenState) {
        this.render();
      }
    });
  }

  public isOpen(): boolean {
    return this.isOpenState;
  }

  public open(latestHud?: MultiplayerHudState): void {
    if (latestHud) this.lastHud = latestHud;
    this.noticeText = '';
    this.noticeIsError = false;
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

  public syncHud(hud: MultiplayerHudState): void {
    const prevKey = this.lastHud
      ? `${this.lastHud.connected}|${this.lastHud.roomCode}|${this.lastHud.players.length}|${this.lastHud.sharedWalletSar}`
      : '';
    const nextKey = `${hud.connected}|${hud.roomCode}|${hud.players.length}|${hud.sharedWalletSar}`;
    this.lastHud = hud;
    if (this.isOpenState && prevKey !== nextKey) {
      this.render();
    }
  }

  public render(): void {
    try {
      const hud = this.lastHud;
      const connected = Boolean(hud?.connected && hud.roomCode);
      const connecting = Boolean(hud?.connecting);
      const configured = this.manager.isSupabaseConfigured();

      this.statusEl.textContent = connected
        ? `متصل · ${hud!.players.length}/${MAX_ROOM_PLAYERS}`
        : connecting
          ? 'جاري الاتصال...'
          : configured
            ? 'جاهز للاتصال'
            : 'وضع فردي (بدون Supabase)';
      this.statusEl.classList.toggle('is-online', connected);

      this.bodyEl.innerHTML = '';

      if (this.noticeText) {
        const notice = document.createElement('div');
        notice.className = this.noticeIsError ? 'mp-notice is-error' : 'shop-notice';
        notice.textContent = this.noticeText;
        this.bodyEl.appendChild(notice);
      }

      if (!configured) {
        const info = document.createElement('div');
        info.className = 'garage-card';
        info.innerHTML = `
          <div class="garage-car-name">الوضع الفردي نشط</div>
          <p class="garage-car-desc">
            لتفعيل الغرف الجماعية عبر الإنترنت (حتى 4 لاعبين عبر Supabase Realtime)، أضف المتغيرين
            <code dir="ltr">VITE_SUPABASE_URL</code> و <code dir="ltr">VITE_SUPABASE_ANON_KEY</code> في ملف <code dir="ltr">.env</code> ثم أعد التشغيل.
            يمكنك الاستمرار في اللعب الفردي بحرية كاملة!
          </p>
        `;
        this.bodyEl.appendChild(info);
      }

      if (connected && hud) {
        this.renderConnectedRoom(hud);
      } else {
        this.renderLobbyForm(connecting, configured);
      }
    } catch (err) {
      console.error('[desert-offroad] MultiplayerModalController.render error:', err);
    }
  }

  private renderLobbyForm(connecting: boolean, configured: boolean): void {
    const card = document.createElement('div');
    card.className = 'garage-card';

    const nameLabel = document.createElement('label');
    nameLabel.className = 'custom-section-label';
    nameLabel.textContent = 'اسم اللاعب';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 18;
    nameInput.className = 'plate-input mp-input-full';
    nameInput.value = this.manager.getPlayerName();
    nameInput.placeholder = 'اكتب اسمك (مثال: أبو فهد)';
    nameInput.addEventListener('input', () => {
      this.manager.setPlayerName(nameInput.value);
    });

    const createBtn = document.createElement('button');
    createBtn.type = 'button';
    createBtn.className = 'garage-action-btn btn-buy';
    createBtn.disabled = connecting || !configured;
    createBtn.textContent = connecting ? 'جاري إنشاء الغرفة...' : 'إنشاء غرفة جديدة (مضيف)';
    createBtn.addEventListener('click', () => {
      void this.manager.createRoom(nameInput.value).then((res) => {
        if (!res.ok) {
          this.noticeText = res.errorAr ?? 'تعذّر إنشاء الغرفة';
          this.noticeIsError = true;
        } else {
          this.noticeText = `تم إنشاء الغرفة ${res.code} ونسخ الكود — شاركه مع أصدقائك (حتى 4 لاعبين)`;
          this.noticeIsError = false;
        }
        this.render();
      });
    });

    const divider = document.createElement('div');
    divider.className = 'hud-divider';

    const joinLabel = document.createElement('label');
    joinLabel.className = 'custom-section-label';
    joinLabel.textContent = 'دخول غرفة موجودة';

    const joinRow = document.createElement('div');
    joinRow.className = 'hud-action-row';

    const codeInput = document.createElement('input');
    codeInput.type = 'text';
    codeInput.maxLength = 12;
    codeInput.dir = 'ltr';
    codeInput.className = 'plate-input mp-code-input';
    codeInput.placeholder = 'KSH-482';

    const joinBtn = document.createElement('button');
    joinBtn.type = 'button';
    joinBtn.className = 'garage-action-btn btn-select';
    joinBtn.disabled = connecting || !configured;
    joinBtn.textContent = 'دخول غرفة';
    joinBtn.addEventListener('click', () => {
      void this.manager.joinRoom(codeInput.value, nameInput.value, false).then((res) => {
        if (!res.ok) {
          this.noticeText = res.errorAr ?? 'تعذّر الدخول للغرفة';
          this.noticeIsError = true;
        } else {
          this.noticeText = 'تم الانضمام للغرفة بنجاح!';
          this.noticeIsError = false;
        }
        this.render();
      });
    });

    joinRow.append(codeInput, joinBtn);
    card.append(nameLabel, nameInput, createBtn, divider, joinLabel, joinRow);
    this.bodyEl.appendChild(card);
  }

  private renderConnectedRoom(hud: MultiplayerHudState): void {
    const roomCard = document.createElement('div');
    roomCard.className = 'garage-card is-active';

    const head = document.createElement('div');
    head.className = 'garage-card-head';
    head.innerHTML = `
      <div>
        <div class="garage-car-name">كود الغرفة: <span dir="ltr">${hud.roomCode}</span></div>
        <div class="garage-car-tier">اللاعبون: ${hud.players.length} / ${MAX_ROOM_PLAYERS} · المحفظة المشتركة: ${hud.sharedWalletSar ?? 0} ريال</div>
      </div>
      <span class="garage-engine-tag">${hud.isHost ? 'المضيف' : 'عضو'}</span>
    `;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'garage-action-btn btn-select';
    copyBtn.textContent = `نسخ كود الغرفة (${hud.roomCode})`;
    copyBtn.addEventListener('click', () => {
      if (hud.roomCode && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(hud.roomCode).then(() => {
          this.noticeText = `تم نسخ الكود ${hud.roomCode}`;
          this.noticeIsError = false;
          this.render();
        });
      }
    });

    const listEl = document.createElement('div');
    listEl.className = 'mp-player-list';
    for (const p of hud.players) {
      const row = document.createElement('div');
      row.className = 'mp-player-row';
      const modeAr = p.mode === 'passenger' ? 'راكب' : p.mode === 'foot' ? 'على القدم' : 'قيادة';
      const carAr = getVehicleSpec(p.vehicleId).nameAr;
      row.innerHTML = `
        <div class="mp-player-name">
          <strong>${p.name}${p.isLocal ? ' (أنت)' : ''}</strong>
          ${p.isHost ? '<span class="garage-pill pill-ok">المضيف</span>' : ''}
        </div>
        <span class="mp-player-meta">${modeAr} · ${carAr}</span>
      `;
      listEl.appendChild(row);
    }

    const tip = document.createElement('p');
    tip.className = 'garage-car-desc';
    tip.textContent =
      'يمكنكم الركوب معاً في نفس السيارة (انزل بـ V واقترب من سيارة صديقك واضغط V للركوب) أو قيادة سيارات منفصلة — والرصيد مشترك للجميع!';

    const leaveBtn = document.createElement('button');
    leaveBtn.type = 'button';
    leaveBtn.className = 'garage-action-btn mp-leave-btn';
    leaveBtn.textContent = 'خروج من الغرفة';
    leaveBtn.addEventListener('click', () => {
      void this.manager.leaveRoom(true).then(() => {
        this.noticeText = '';
        this.render();
      });
    });

    roomCard.append(head, copyBtn, listEl, tip, leaveBtn);
    this.bodyEl.appendChild(roomCard);
  }
}
