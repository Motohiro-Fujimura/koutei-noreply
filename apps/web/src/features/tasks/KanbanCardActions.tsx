import { Button, Menu } from '@mantine/core';
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

/**
 * かんばんのカードの操作ボタン（BUG-008 K2）。カードは 500 枚並ぶため、1 枚ごとに Mantine の
 * `Button`・`Menu` を持たせると描画が重い。見た目は Mantine の Button（variant default / subtle・
 * compact-sm / md）と同じになるよう `.kcard-btn`（styles.css）で合わせた普通の `<button>` にする。
 * ⋮ のメニューは押されたときだけ Mantine の `Menu` を作る（`CardMoreMenu`）。
 */
export function CardButton({
  variant,
  large,
  children,
  ...rest
}: {
  variant: 'default' | 'subtle';
  /** スマートフォン（Mantine の size="md" 相当）。false は compact-sm */
  large: boolean;
  children: ReactNode;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'className'>) {
  return (
    <button
      type="button"
      className={`kcard-btn kcard-btn-${variant}${large ? ' kcard-btn-md' : ''}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface MoreMenuItem {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}

/**
 * ⋮ のメニュー。閉じている間は普通のボタンだけ。押されたら Mantine の `Menu` を作ってすぐ開く
 * （ボタンを作り直すので、先に焦点を新しいボタンへ移してから開く。閉じたときの焦点の戻り先も同じボタン）。
 */
export function CardMoreMenu({
  ariaLabel,
  large,
  disabled,
  items,
  onMenuOpenChange,
}: {
  ariaLabel: string;
  large: boolean;
  disabled: boolean;
  items: () => readonly MoreMenuItem[];
  /** メニューの開閉を外へ知らせる（K1 の仮想化が、開いているカードを描画から外さないために使う） */
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const [armed, setArmed] = useState(false);
  if (!armed) {
    return (
      <CardButton
        variant="subtle"
        large={large}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setArmed(true)}
      >
        ⋮
      </CardButton>
    );
  }
  return (
    <ArmedMenu
      ariaLabel={ariaLabel}
      large={large}
      disabled={disabled}
      items={items}
      onMenuOpenChange={onMenuOpenChange}
    />
  );
}

function ArmedMenu({
  ariaLabel,
  large,
  disabled,
  items,
  onMenuOpenChange,
}: {
  ariaLabel: string;
  large: boolean;
  disabled: boolean;
  items: () => readonly MoreMenuItem[];
  /** メニューの開閉を外へ知らせる（K1 の仮想化が、開いているカードを描画から外さないために使う） */
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const [opened, setOpened] = useState(false);
  const target = useRef<HTMLButtonElement>(null);
  const notify = useRef(onMenuOpenChange);
  useEffect(() => {
    notify.current = onMenuOpenChange;
  });
  const change = (next: boolean) => {
    setOpened(next);
    notify.current?.(next);
  };
  // 開いたまま外される（カードが消える）ときも閉じたと知らせる
  const openRef = useRef(false);
  useEffect(() => {
    openRef.current = opened;
  }, [opened]);
  useEffect(
    () => () => {
      if (openRef.current) notify.current?.(false);
    },
    [],
  );
  useEffect(() => {
    target.current?.focus();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 新しいボタンへ焦点を移した後で開く（閉じたときの焦点の戻り先をこのボタンにするため）
    change(true);
  }, []);
  return (
    <Menu withinPortal position="bottom-end" disabled={disabled} opened={opened} onChange={change}>
      <Menu.Target>
        <Button
          ref={target}
          size={large ? 'md' : 'compact-sm'}
          variant="subtle"
          aria-label={ariaLabel}
          disabled={disabled}
        >
          ⋮
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {items().map((item) => (
          <Menu.Item key={item.label} disabled={item.disabled} onClick={item.onClick}>
            {item.label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
