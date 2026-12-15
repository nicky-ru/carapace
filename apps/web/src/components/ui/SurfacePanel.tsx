import type { ReactElement, ReactNode } from 'react';

interface SurfacePanelProps {
  readonly title?: string | undefined;
  readonly headingId?: string | undefined;
  readonly headerRight?: ReactNode | undefined;
  readonly children: ReactNode;
  readonly className?: string | undefined;
  readonly as?: 'section' | 'footer' | 'div' | undefined;
  readonly noBodyPadding?: boolean | undefined;
}

export function SurfacePanel({
  title,
  headingId,
  headerRight,
  children,
  className,
  as = 'section',
  noBodyPadding = false,
}: SurfacePanelProps): ReactElement {
  const Tag = as;
  const panelClass = className ? `c-panel ${className}` : 'c-panel';

  return (
    <Tag className={panelClass}>
      {title ? (
        <div className="c-strip">
          <h2 id={headingId} className="c-strip-title">
            {title}
          </h2>
          {headerRight ? <div>{headerRight}</div> : null}
        </div>
      ) : null}
      {noBodyPadding ? (
        children
      ) : (
        <div className="c-panel-body">{children}</div>
      )}
    </Tag>
  );
}
