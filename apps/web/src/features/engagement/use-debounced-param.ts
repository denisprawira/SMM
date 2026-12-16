import { useEffect, useState } from 'react'

/** Debounced text field bound to a URL param. */
export function useDebouncedParam(value: string | undefined, apply: (v: string | undefined) => void, ms = 300) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText(value ?? ''), [value])
  useEffect(() => {
    if ((value ?? '') === text) return
    const id = setTimeout(() => apply(text.trim() || undefined), ms)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- apply is a fresh closure each render
  }, [text])
  return [text, setText] as const
}
