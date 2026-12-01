import { useId, type ReactNode } from 'react'

interface CardProps {
  title: string
  children: ReactNode
}

export function Card({ title, children }: CardProps) {
  const titleId = useId()
  return (
    <section className="vm-card" aria-labelledby={titleId}>
      <h2 className="vm-card-title" id={titleId}>{title}</h2>
      {children}
    </section>
  )
}

export function Body({ children, strong = false }: { children: ReactNode; strong?: boolean }) {
  return <p className={strong ? 'vm-body vm-body--strong' : 'vm-body'}>{children}</p>
}
