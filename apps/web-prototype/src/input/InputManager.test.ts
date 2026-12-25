import { describe, expect, it, vi } from 'vitest';
import { InputManager } from './InputManager';

class FakeKeyEvent extends Event {
  code: string;
  repeat: boolean;
  constructor(type: string, code: string, repeat = false) {
    super(type, { cancelable: true });
    this.code = code;
    this.repeat = repeat;
  }
}

class FakePointerEvent extends Event {
  pointerId: number;
  clientX: number;
  clientY: number;
  pointerType = 'mouse';
  constructor(type: string, clientX: number, clientY: number, pointerId = 1) {
    super(type, { cancelable: true });
    this.clientX = clientX;
    this.clientY = clientY;
    this.pointerId = pointerId;
  }
}

function createTarget(): EventTarget {
  return new EventTarget();
}

describe('InputManager', () => {
  it('maps keyboard WASD / Space / E / V into unified snapshot edges', () => {
    const target = createTarget();
    const input = new InputManager({ target, enableGamepad: false });
    let snapshot = input.update(1 / 60);
    expect(snapshot.moveX).toBe(0);
    expect(snapshot.moveY).toBe(0);
    expect(snapshot.moving).toBe(false);

    target.dispatchEvent(new FakeKeyEvent('keydown', 'KeyW'));
    target.dispatchEvent(new FakeKeyEvent('keydown', 'KeyD'));
    snapshot = input.update(1 / 60);
    expect(snapshot.moveX).toBe(1);
    expect(snapshot.moveY).toBe(1);
    expect(snapshot.moving).toBe(true);

    target.dispatchEvent(new FakeKeyEvent('keydown', 'Space'));
    snapshot = input.update(1 / 60);
    expect(snapshot.jump).toBe(true);
    expect(snapshot.jumpPressed).toBe(true);
    snapshot = input.update(1 / 60);
    expect(snapshot.jump).toBe(true);
    expect(snapshot.jumpPressed).toBe(false); // 按住不重复触发

    target.dispatchEvent(new FakeKeyEvent('keydown', 'KeyE'));
    target.dispatchEvent(new FakeKeyEvent('keydown', 'KeyV'));
    snapshot = input.update(1 / 60);
    expect(snapshot.interactPressed).toBe(true);
    expect(snapshot.toggleViewPressed).toBe(true);
    snapshot = input.update(1 / 60);
    expect(snapshot.interactPressed).toBe(false);
    expect(snapshot.toggleViewPressed).toBe(false);

    target.dispatchEvent(new FakeKeyEvent('keyup', 'KeyW'));
    target.dispatchEvent(new FakeKeyEvent('keyup', 'KeyD'));
    target.dispatchEvent(new FakeKeyEvent('keyup', 'Space'));
    snapshot = input.update(1 / 60);
    expect(snapshot.moveX).toBe(0);
    expect(snapshot.moveY).toBe(0);
    expect(snapshot.jump).toBe(false);
    expect(snapshot.moving).toBe(false);

    // 重复 keydown 不产生额外跳跃边沿
    target.dispatchEvent(new FakeKeyEvent('keydown', 'Space'));
    expect(input.update(1 / 60).jumpPressed).toBe(true);
    target.dispatchEvent(new FakeKeyEvent('keydown', 'Space', true));
    const repeatSnapshot = input.update(1 / 60);
    expect(repeatSnapshot.jumpPressed).toBe(false);

    // 失焦清空按键
    target.dispatchEvent(new Event('blur'));
    expect(input.update(1 / 60).jump).toBe(false);
    input.dispose();
  });

  it('handles pointer drag look, pointer release and touch virtual controls', () => {
    const target = createTarget();
    const input = new InputManager({
      target,
      enableGamepad: false,
      lookSensitivity: 0.002,
    });
    target.dispatchEvent(new FakePointerEvent('pointerdown', 100, 100));
    target.dispatchEvent(new FakePointerEvent('pointermove', 150, 130));
    let snapshot = input.update(1 / 60);
    expect(snapshot.lookX).toBeCloseTo(0.1, 6);
    expect(snapshot.lookY).toBeCloseTo(0.06, 6);
    // 下一帧清零
    snapshot = input.update(1 / 60);
    expect(snapshot.lookX).toBe(0);
    expect(snapshot.lookY).toBe(0);

    target.dispatchEvent(new FakePointerEvent('pointerup', 150, 130));
    target.dispatchEvent(new FakePointerEvent('pointermove', 200, 200));
    expect(input.update(1 / 60).lookX).toBe(0);

    // 触控虚拟摇杆 + 按钮边沿
    input.setTouchMove(0.6, 0.8);
    input.triggerJump();
    input.triggerInteract();
    input.triggerToggleView();
    input.addLookDelta(50, -25); // 0.1, -0.05 rad
    snapshot = input.update(1 / 60);
    expect(snapshot.moveX).toBeCloseTo(0.6, 6);
    expect(snapshot.moveY).toBeCloseTo(0.8, 6);
    expect(snapshot.jump).toBe(true);
    expect(snapshot.jumpPressed).toBe(true);
    expect(snapshot.interactPressed).toBe(true);
    expect(snapshot.toggleViewPressed).toBe(true);
    expect(snapshot.lookX).toBeCloseTo(0.1, 6);
    expect(snapshot.lookY).toBeCloseTo(-0.05, 6);

    snapshot = input.update(1 / 60);
    expect(snapshot.jump).toBe(false);
    expect(snapshot.jumpPressed).toBe(false);
    expect(snapshot.interactPressed).toBe(false);
    expect(snapshot.toggleViewPressed).toBe(false);
    expect(snapshot.moveX).toBeCloseTo(0.6, 6); // 摇杆持续生效

    input.setTouchJumpHeld(true);
    expect(input.update(1 / 60).jump).toBe(true);
    input.setTouchJumpHeld(false);
    expect(input.update(1 / 60).jump).toBe(false);

    input.addLookRadians(0.2, -0.1);
    snapshot = input.update(1 / 60);
    expect(snapshot.lookX).toBeCloseTo(0.2, 6);
    expect(snapshot.lookY).toBeCloseTo(-0.1, 6);

    input.setTouchMove(5, -5);
    snapshot = input.update(1 / 60);
    expect(snapshot.moveX).toBe(1);
    expect(snapshot.moveY).toBe(-1);
    input.dispose();
  });

  it('polls standard gamepad mapping, deadzone and edge-triggered buttons', () => {
    const makePad = (axes: number[], pressed: boolean[]): Gamepad =>
      ({
        axes,
        buttons: pressed.map((value) => ({ pressed: value, value: value ? 1 : 0 })),
        connected: true,
      }) as unknown as Gamepad;

    let pad = makePad([0.5, -1, 0.3, -0.4], [false, false, false]);
    const input = new InputManager({
      target: null,
      enableKeyboard: false,
      enableMouse: false,
      gamepadDeadzone: 0.15,
      gamepadLookRadPerSec: 3,
      getGamepads: () => [pad],
    });
    const dt = 1 / 30;
    let snapshot = input.update(dt);
    expect(snapshot.moveX).toBeCloseTo((0.5 - 0.15) / 0.85, 6);
    expect(snapshot.moveY).toBe(1);
    expect(snapshot.lookX).toBeCloseTo(((0.3 - 0.15) / 0.85) * 3 * dt, 6);
    expect(snapshot.lookY).toBeCloseTo(((-0.4 + 0.15) / 0.85) * 3 * dt, 6);
    expect(snapshot.jumpPressed).toBe(false);

    // A 键边沿 → 跳跃；持续按住不重复
    pad = makePad([0, 0, 0, 0], [true, false, false]);
    snapshot = input.update(dt);
    expect(snapshot.jump).toBe(true);
    expect(snapshot.jumpPressed).toBe(true);
    snapshot = input.update(dt);
    expect(snapshot.jump).toBe(true);
    expect(snapshot.jumpPressed).toBe(false);

    // B 切视角、X 交互
    pad = makePad([0, 0, 0, 0], [false, true, true]);
    snapshot = input.update(dt);
    expect(snapshot.toggleViewPressed).toBe(true);
    expect(snapshot.interactPressed).toBe(true);
    expect(snapshot.jump).toBe(false);
    snapshot = input.update(dt);
    expect(snapshot.toggleViewPressed).toBe(false);
    expect(snapshot.interactPressed).toBe(false);

    // 摇杆落在死区内 → 0
    pad = makePad([0.1, -0.1, 0.05, 0.05], [false, false, false]);
    snapshot = input.update(dt);
    expect(snapshot.moveX).toBe(0);
    expect(snapshot.moveY).toBe(0);
    expect(snapshot.lookX).toBe(0);
    input.dispose();
  });

  it('handles missing gamepad provider and disposes listeners safely', () => {
    const target = createTarget();
    const input = new InputManager({ target, getGamepads: null });
    expect(input.update(1 / 60).moveX).toBe(0);
    target.dispatchEvent(new FakeKeyEvent('keydown', 'KeyW'));
    expect(input.update(1 / 60).moveY).toBe(1);
    input.dispose();
    expect(input.isDisposed).toBe(true);
    expect(input.update(1 / 60).moveY).toBe(0);
    expect(input.update(1 / 60).lookX).toBe(0);
    input.dispose();
    input.triggerJump();
    expect(input.update(1 / 60).jumpPressed).toBe(false);
    void vi;
  });
});
