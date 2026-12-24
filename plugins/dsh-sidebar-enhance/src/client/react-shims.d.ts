/**
 * Minimal React / JSX + DSH dev-only type shims for offline Nix + TypeScript checks.
 * At runtime in DSH Web UI, `react`, `react/jsx-runtime`, and `react-dom` are
 * provided by `@deepseek-ai/dsh-client-ui-react`'s shared browser module table;
 * `@deepseek-ai/dsh-client-store` and `@deepseek-ai/dsh-client-config/types` are
 * erased type-only imports (zero runtime `require()`).
 */

declare module '@deepseek-ai/dsh-client-store' {
  export interface ObservableSnapshot<T> {
    getSnapshot(): T
    subscribe(listener: () => void): () => void
  }

  export type SnapshotSelectorHook<S> = {
    (): S
    <R>(selector: (state: S) => R, equal?: (a: R, b: R) => boolean): R
  }

  export type StoreDecl = unknown
  export type HandleOf<H> = H
  export type BoundActions<H> = H extends { actions: infer A } ? A : Record<string, never>
  export type PropsStore<H> = [H] extends [undefined]
    ? object
    : [H] extends [never]
      ? object
      : object
}

declare module '@deepseek-ai/dsh-client-config/types' {
  export interface SyncedConfigRef<T> {
    get(): T | undefined
    subscribe(listener: () => void): () => void
  }

  export type SyncedConfig<T extends object> = {
    readonly [K in keyof T]?: SyncedConfigRef<T[K]>
  }
}

declare module 'react' {
  export type Key = string | number | bigint

  export type ReactNode =
    | ReactElement
    | string
    | number
    | bigint
    | boolean
    | null
    | undefined
    | Iterable<ReactNode>

  export interface ReactElement<P = unknown, T = unknown> {
    type: T
    props: P
    key: string | null
  }

  export type FC<P = object> = FunctionComponent<P>

  export interface FunctionComponent<P = object> {
    (props: P): ReactNode
    displayName?: string | undefined
  }

  export type ComponentType<P = object> = FunctionComponent<P>

  export type RefCallback<T> = {
    bivarianceHack(instance: T | null): void | (() => void)
  }['bivarianceHack']

  export interface RefObject<T> {
    current: T
  }

  export type Ref<T> = RefCallback<T> | RefObject<T | null> | null | undefined

  export interface CSSProperties {
    [property: string]: string | number | undefined
  }

  export interface SyntheticEvent<T = Element, E = Event> {
    nativeEvent: E
    currentTarget: EventTarget & T
    target: EventTarget
    bubbles: boolean
    cancelable: boolean
    defaultPrevented: boolean
    preventDefault(): void
    stopPropagation(): void
  }

  export interface PointerEvent<T = Element> extends SyntheticEvent<T, globalThis.PointerEvent> {
    clientX: number
    clientY: number
    button: number
    pointerId: number
  }

  export interface MouseEvent<T = Element> extends SyntheticEvent<T, globalThis.MouseEvent> {
    clientX: number
    clientY: number
    button: number
  }

  export interface FocusEvent<T = Element> extends SyntheticEvent<T, globalThis.FocusEvent> {
    relatedTarget: EventTarget | null
  }

  export interface KeyboardEvent<T = Element> extends SyntheticEvent<T, globalThis.KeyboardEvent> {
    key: string
    code: string
  }

  export interface DOMAttributes<T> {
    children?: ReactNode | undefined
    onClick?: ((event: MouseEvent<T>) => void) | undefined
    onMouseEnter?: ((event: MouseEvent<T>) => void) | undefined
    onMouseLeave?: ((event: MouseEvent<T>) => void) | undefined
    onPointerDown?: ((event: PointerEvent<T>) => void) | undefined
    onPointerEnter?: ((event: PointerEvent<T>) => void) | undefined
    onPointerMove?: ((event: PointerEvent<T>) => void) | undefined
    onPointerLeave?: ((event: PointerEvent<T>) => void) | undefined
    onFocus?: ((event: FocusEvent<T>) => void) | undefined
    onFocusCapture?: ((event: FocusEvent<T>) => void) | undefined
    onBlur?: ((event: FocusEvent<T>) => void) | undefined
    onKeyDown?: ((event: KeyboardEvent<T>) => void) | undefined
  }

  export interface HTMLAttributes<T = HTMLElement> extends DOMAttributes<T> {
    key?: Key | null | undefined
    ref?: Ref<T> | undefined
    id?: string | undefined
    className?: string | undefined
    style?: CSSProperties | undefined
    role?: string | undefined
    tabIndex?: number | undefined
    hidden?: boolean | undefined
    inert?: string | boolean | undefined
    title?: string | undefined
    'aria-label'?: string | undefined
    'aria-labelledby'?: string | undefined
    'aria-describedby'?: string | undefined
    'aria-hidden'?: boolean | 'true' | 'false' | undefined
    'aria-current'?: boolean | 'page' | 'step' | 'location' | 'date' | 'time' | 'true' | 'false' | undefined
    'aria-pressed'?: boolean | 'mixed' | 'true' | 'false' | undefined
    'aria-expanded'?: boolean | 'true' | 'false' | undefined
    'aria-haspopup'?: boolean | 'menu' | 'listbox' | 'tree' | 'grid' | 'dialog' | 'true' | 'false' | undefined
    'aria-modal'?: boolean | 'true' | 'false' | undefined
    'aria-live'?: 'off' | 'assertive' | 'polite' | undefined
    'aria-keyshortcuts'?: string | undefined
    [dataAttr: `data-${string}`]: string | number | boolean | undefined
  }

  export interface ButtonHTMLAttributes<T = HTMLButtonElement> extends HTMLAttributes<T> {
    type?: 'button' | 'submit' | 'reset' | undefined
    disabled?: boolean | undefined
  }

  export interface SVGProps<T = SVGSVGElement> extends HTMLAttributes<T> {
    width?: number | string | undefined
    height?: number | string | undefined
    viewBox?: string | undefined
    fill?: string | undefined
    stroke?: string | undefined
    strokeWidth?: number | string | undefined
    strokeLinecap?: 'butt' | 'round' | 'square' | 'inherit' | undefined
    strokeLinejoin?: 'miter' | 'round' | 'bevel' | 'inherit' | undefined
    opacity?: number | string | undefined
    d?: string | undefined
    x?: number | string | undefined
    y?: number | string | undefined
    x1?: number | string | undefined
    y1?: number | string | undefined
    x2?: number | string | undefined
    y2?: number | string | undefined
    cx?: number | string | undefined
    cy?: number | string | undefined
    r?: number | string | undefined
    rx?: number | string | undefined
    ry?: number | string | undefined
  }

  export type SetStateAction<S> = S | ((prevState: S) => S)
  export type Dispatch<A> = (value: A) => void
  export type DependencyList = readonly unknown[]
  export type EffectCallback = () => void | (() => void)

  export function useState<S>(initialState: S | (() => S)): [S, Dispatch<SetStateAction<S>>]
  export function useState<S = undefined>(): [S | undefined, Dispatch<SetStateAction<S | undefined>>]
  export function useRef<T>(initialValue: T): RefObject<T>
  export function useRef<T>(initialValue: T | null): RefObject<T | null>
  export function useEffect(effect: EffectCallback, deps?: DependencyList): void
  export function useLayoutEffect(effect: EffectCallback, deps?: DependencyList): void
  export function useMemo<T>(factory: () => T, deps: DependencyList): T
  export function useCallback<T extends (...args: never[]) => unknown>(callback: T, deps: DependencyList): T
  export function useId(): string
  export function memo<P extends object>(
    component: (props: P) => ReactElement | null,
    propsAreEqual?: (prevProps: Readonly<P>, nextProps: Readonly<P>) => boolean,
  ): (props: P) => ReactElement | null
  export function createElement(type: unknown, props?: Record<string, unknown> | null, ...children: ReactNode[]): ReactElement
  export const Fragment: unique symbol

  export namespace JSX {
    export type Element = ReactElement
    export interface IntrinsicAttributes {
      key?: Key | null | undefined
    }
    export interface ElementChildrenAttribute {
      children: object
    }
    export interface IntrinsicElements {
      div: HTMLAttributes<HTMLDivElement>
      span: HTMLAttributes<HTMLSpanElement>
      p: HTMLAttributes<HTMLParagraphElement>
      button: ButtonHTMLAttributes<HTMLButtonElement>
      nav: HTMLAttributes<HTMLElement>
      aside: HTMLAttributes<HTMLElement>
      section: HTMLAttributes<HTMLElement>
      header: HTMLAttributes<HTMLElement>
      kbd: HTMLAttributes<HTMLElement>
      svg: SVGProps<SVGSVGElement>
      path: SVGProps<SVGPathElement>
      rect: SVGProps<SVGRectElement>
      line: SVGProps<SVGLineElement>
      circle: SVGProps<SVGCircleElement>
    }
  }
}

declare module 'react/jsx-runtime' {
  import type { Key, ReactElement, ReactNode } from 'react'
  export { Fragment } from 'react'
  export type { JSX } from 'react'
  export function jsx(type: unknown, props: Record<string, unknown>, key?: Key): ReactElement
  export function jsxs(type: unknown, props: Record<string, unknown>, key?: Key): ReactElement
  export function jsxDEV(type: unknown, props: Record<string, unknown>, key?: Key): ReactElement
  export type { ReactNode }
}

declare module 'react-dom' {
  import type { ReactNode } from 'react'
  export function createPortal(children: ReactNode, container: Element | DocumentFragment, key?: string | null): ReactNode
}
