/**
 * 多端统一输入管理器（T09）：
 * - 键盘 WASD / 方向键 + Space 跳跃 + E 交互 + V 切换视角；
 * - 鼠标 / 触屏拖拽视角（lookX/lookY 以弧度累积，非像素）；
 * - 触控虚拟摇杆事件入口（setTouchMove / triggerJump / triggerInteract / triggerToggleView）；
 * - 标准 Gamepad API（左摇杆移动、右摇杆视角、A 跳、B 切视角、X 交互）。
 * update() 复用同一个 snapshot 对象，避免每帧分配；无浏览器环境可安全构造（虚拟输入/测试用）。
 */

export interface InputSnapshot {
  moveX: number;
  moveY: number;
  /** 视角增量（弧度）：yaw 减少 = lookX，pitch 增加 = lookY（相机自行决定符号约定）。 */
  lookX: number;
  lookY: number;
  jump: boolean;
  jumpPressed: boolean;
  interactPressed: boolean;
  toggleViewPressed: boolean;
  moving: boolean;
}

export interface InputManagerOptions {
  /** 键盘 / 指针事件监听目标；默认 window（若存在）。 */
  target?: EventTarget | null;
  enableKeyboard?: boolean;
  enableMouse?: boolean;
  enableGamepad?: boolean;
  gamepadIndex?: number;
  gamepadDeadzone?: number;
  /** 右摇杆视角速度（弧度/秒）。 */
  gamepadLookRadPerSec?: number;
  /** 鼠标/触屏拖拽视角灵敏度（弧度/像素）。 */
  lookSensitivity?: number;
  /** 便于测试注入；默认读取 navigator.getGamepads。 */
  getGamepads?: (() => ReadonlyArray<Gamepad | null> | null) | null;
}

const KEY_LEFT = new Set(['KeyA', 'ArrowLeft']);
const KEY_RIGHT = new Set(['KeyD', 'ArrowRight']);
const KEY_FORWARD = new Set(['KeyW', 'ArrowUp']);
const KEY_BACKWARD = new Set(['KeyS', 'ArrowDown']);
const MAPPED_CODES = new Set([
  ...KEY_LEFT,
  ...KEY_RIGHT,
  ...KEY_FORWARD,
  ...KEY_BACKWARD,
  'Space',
  'KeyE',
  'KeyV',
]);

const DEFAULT_GAMEPAD_INDEX = 0;
const DEFAULT_DEADZONE = 0.15;
const DEFAULT_GAMEPAD_LOOK_RAD_PER_SEC = 2.6;
const DEFAULT_LOOK_SENSITIVITY = 0.0025;
const MAX_UPDATE_SEC = 0.1;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export class InputManager {
  readonly snapshot: InputSnapshot = {
    moveX: 0,
    moveY: 0,
    lookX: 0,
    lookY: 0,
    jump: false,
    jumpPressed: false,
    interactPressed: false,
    toggleViewPressed: false,
    moving: false,
  };

  private readonly target: EventTarget | null;
  private readonly enableKeyboard: boolean;
  private readonly enableMouse: boolean;
  private readonly enableGamepad: boolean;
  private readonly gamepadIndex: number;
  private readonly gamepadDeadzone: number;
  private readonly gamepadLookRadPerSec: number;
  private readonly lookSensitivity: number;
  private readonly getGamepads: (() => ReadonlyArray<Gamepad | null> | null) | null;
  private readonly pressedKeys = new Set<string>();
  private lookAccumX = 0;
  private lookAccumY = 0;
  private pendingJump = false;
  private pendingInteract = false;
  private pendingToggleView = false;
  private touchMoveX = 0;
  private touchMoveY = 0;
  private touchJumpHeld = false;
  private gamepadMoveX = 0;
  private gamepadMoveY = 0;
  private gamepadJumpHeld = false;
  private previousJump = false;
  private previousGamepadJump = false;
  private previousGamepadInteract = false;
  private previousGamepadToggle = false;
  private pointerActive = false;
  private pointerId: number | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private disposed = false;

  constructor(options: InputManagerOptions = {}) {
    this.target =
      options.target !== undefined
        ? options.target
        : typeof window !== 'undefined'
          ? window
          : null;
    this.enableKeyboard = options.enableKeyboard ?? true;
    this.enableMouse = options.enableMouse ?? true;
    this.enableGamepad = options.enableGamepad ?? true;
    this.gamepadIndex = options.gamepadIndex ?? DEFAULT_GAMEPAD_INDEX;
    this.gamepadDeadzone = clamp(options.gamepadDeadzone ?? DEFAULT_DEADZONE, 0, 0.9);
    this.gamepadLookRadPerSec =
      options.gamepadLookRadPerSec ?? DEFAULT_GAMEPAD_LOOK_RAD_PER_SEC;
    this.lookSensitivity = options.lookSensitivity ?? DEFAULT_LOOK_SENSITIVITY;
    this.getGamepads =
      options.getGamepads !== undefined
        ? options.getGamepads
        : typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
          ? () => navigator.getGamepads()
          : null;

    if (this.target) {
      if (this.enableKeyboard) {
        this.target.addEventListener('keydown', this.handleKeyDown as EventListener);
        this.target.addEventListener('keyup', this.handleKeyUp as EventListener);
        this.target.addEventListener('blur', this.handleBlur as EventListener);
      }
      if (this.enableMouse) {
        this.target.addEventListener('pointerdown', this.handlePointerDown as EventListener);
        this.target.addEventListener('pointermove', this.handlePointerMove as EventListener);
        this.target.addEventListener('pointerup', this.handlePointerUp as EventListener);
        this.target.addEventListener('pointercancel', this.handlePointerUp as EventListener);
      }
    }
  }

  /** 触控虚拟摇杆（左摇杆）：x 向右，y 向前。 */
  setTouchMove(x: number, y: number): void {
    this.touchMoveX = clamp(finiteOr(x, 0), -1, 1);
    this.touchMoveY = clamp(finiteOr(y, 0), -1, 1);
  }

  /** 触控跳跃按钮按下（单次边沿）。 */
  triggerJump(): void {
    this.pendingJump = true;
  }

  setTouchJumpHeld(held: boolean): void {
    this.touchJumpHeld = held;
  }

  triggerInteract(): void {
    this.pendingInteract = true;
  }

  triggerToggleView(): void {
    this.pendingToggleView = true;
  }

  /** 触屏拖拽视角（像素增量，按 lookSensitivity 转为弧度）。 */
  addLookDelta(deltaX: number, deltaY: number): void {
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return;
    this.lookAccumX += deltaX * this.lookSensitivity;
    this.lookAccumY += deltaY * this.lookSensitivity;
  }

  /** 直接注入弧度增量（测试或手柄 / 自动化脚本使用）。 */
  addLookRadians(deltaYaw: number, deltaPitch: number): void {
    if (!Number.isFinite(deltaYaw) || !Number.isFinite(deltaPitch)) return;
    this.lookAccumX += deltaYaw;
    this.lookAccumY += deltaPitch;
  }

  /**
   * 每帧调用：轮询手柄、合并键盘/触控/手柄输入、计算边沿并返回复用的 snapshot。
   * lookX/lookY 与按键边沿在返回后清零，下一帧重新累积。
   */
  update(dt: number = 1 / 60): InputSnapshot {
    const step = clamp(finiteOr(dt, 1 / 60), 0, MAX_UPDATE_SEC);
    if (!this.disposed) {
      this.pollGamepad(step);
    }

    let keyX = 0;
    let keyY = 0;
    if (!this.disposed) {
      for (const code of this.pressedKeys) {
        if (KEY_LEFT.has(code)) keyX -= 1;
        if (KEY_RIGHT.has(code)) keyX += 1;
        if (KEY_FORWARD.has(code)) keyY += 1;
        if (KEY_BACKWARD.has(code)) keyY -= 1;
      }
    }
    const moveX = clamp(keyX + this.touchMoveX + this.gamepadMoveX, -1, 1);
    const moveY = clamp(keyY + this.touchMoveY + this.gamepadMoveY, -1, 1);
    const keyboardJump = !this.disposed && this.pressedKeys.has('Space');
    const jumpHeld = keyboardJump || this.touchJumpHeld || this.gamepadJumpHeld;
    const jump = jumpHeld || this.pendingJump;
    const jumpPressed =
      !this.disposed && (this.pendingJump || (jumpHeld && !this.previousJump));
    const interactPressed = !this.disposed && this.pendingInteract;
    const toggleViewPressed = !this.disposed && this.pendingToggleView;

    this.snapshot.moveX = moveX;
    this.snapshot.moveY = moveY;
    this.snapshot.lookX = this.disposed ? 0 : this.lookAccumX;
    this.snapshot.lookY = this.disposed ? 0 : this.lookAccumY;
    this.snapshot.jump = jump;
    this.snapshot.jumpPressed = jumpPressed;
    this.snapshot.interactPressed = interactPressed;
    this.snapshot.toggleViewPressed = toggleViewPressed;
    this.snapshot.moving = Math.hypot(moveX, moveY) > 0.12;

    this.previousJump = jumpHeld;
    this.pendingJump = false;
    this.pendingInteract = false;
    this.pendingToggleView = false;
    this.lookAccumX = 0;
    this.lookAccumY = 0;
    return this.snapshot;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.target) {
      if (this.enableKeyboard) {
        this.target.removeEventListener('keydown', this.handleKeyDown as EventListener);
        this.target.removeEventListener('keyup', this.handleKeyUp as EventListener);
        this.target.removeEventListener('blur', this.handleBlur as EventListener);
      }
      if (this.enableMouse) {
        this.target.removeEventListener('pointerdown', this.handlePointerDown as EventListener);
        this.target.removeEventListener('pointermove', this.handlePointerMove as EventListener);
        this.target.removeEventListener('pointerup', this.handlePointerUp as EventListener);
        this.target.removeEventListener('pointercancel', this.handlePointerUp as EventListener);
      }
    }
    this.pressedKeys.clear();
    this.pendingJump = false;
    this.pendingInteract = false;
    this.pendingToggleView = false;
    this.lookAccumX = 0;
    this.lookAccumY = 0;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed) return;
    const code = event.code;
    if (MAPPED_CODES.has(code) && event.cancelable) {
      event.preventDefault();
    }
    if (event.repeat) return;
    this.pressedKeys.add(code);
    if (code === 'Space') this.pendingJump = true;
    if (code === 'KeyE') this.pendingInteract = true;
    if (code === 'KeyV') this.pendingToggleView = true;
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };

  private readonly handleBlur = (): void => {
    this.pressedKeys.clear();
  };

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.disposed) return;
    if (this.pointerActive) return;
    this.pointerActive = true;
    this.pointerId = event.pointerId;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.disposed || !this.pointerActive) return;
    if (this.pointerId !== null && event.pointerId !== this.pointerId) return;
    const dx = event.clientX - this.lastPointerX;
    const dy = event.clientY - this.lastPointerY;
    this.lastPointerX = event.clientX;
    this.lastPointerY = event.clientY;
    this.lookAccumX += dx * this.lookSensitivity;
    this.lookAccumY += dy * this.lookSensitivity;
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.pointerId !== null && event.pointerId !== this.pointerId) return;
    this.pointerActive = false;
    this.pointerId = null;
  };

  private pollGamepad(dt: number): void {
    if (!this.enableGamepad || !this.getGamepads) {
      this.gamepadMoveX = 0;
      this.gamepadMoveY = 0;
      this.gamepadJumpHeld = false;
      return;
    }
    const pads = this.getGamepads();
    let pad: Gamepad | null = null;
    if (pads) {
      if (this.gamepadIndex >= 0 && this.gamepadIndex < pads.length) {
        pad = pads[this.gamepadIndex] ?? null;
      }
      if (!pad) {
        for (const candidate of pads) {
          if (candidate) {
            pad = candidate;
            break;
          }
        }
      }
    }
    if (!pad) {
      this.gamepadMoveX = 0;
      this.gamepadMoveY = 0;
      this.gamepadJumpHeld = false;
      this.previousGamepadJump = false;
      this.previousGamepadInteract = false;
      this.previousGamepadToggle = false;
      return;
    }
    const axis = (index: number): number => {
      const value = pad?.axes?.[index] ?? 0;
      return Number.isFinite(value) ? value : 0;
    };
    const applyDeadzone = (value: number): number => {
      const magnitude = Math.abs(value);
      if (magnitude <= this.gamepadDeadzone) return 0;
      const normalized =
        (magnitude - this.gamepadDeadzone) / Math.max(0.0001, 1 - this.gamepadDeadzone);
      return Math.sign(value) * clamp(normalized, 0, 1);
    };
    this.gamepadMoveX = applyDeadzone(axis(0));
    this.gamepadMoveY = -applyDeadzone(axis(1));
    const lookX = applyDeadzone(axis(2));
    const lookY = applyDeadzone(axis(3));
    if (lookX !== 0 || lookY !== 0) {
      const scale = this.gamepadLookRadPerSec * dt;
      this.lookAccumX += lookX * scale;
      this.lookAccumY += lookY * scale;
    }
    const jump = pad.buttons?.[0]?.pressed === true;
    const toggle = pad.buttons?.[1]?.pressed === true;
    const interact = pad.buttons?.[2]?.pressed === true;
    if (jump && !this.previousGamepadJump) this.pendingJump = true;
    if (interact && !this.previousGamepadInteract) this.pendingInteract = true;
    if (toggle && !this.previousGamepadToggle) this.pendingToggleView = true;
    this.previousGamepadJump = jump;
    this.previousGamepadInteract = interact;
    this.previousGamepadToggle = toggle;
    this.gamepadJumpHeld = jump;
  }
}
