import type { Org } from '@hearth/shared';

export function OrgBadge({ org, size = 40 }: { org: Pick<Org, 'name' | 'color' | 'iconUrl'>; size?: number }) {
  return (
    <span className="org-badge" style={{ background: org.iconUrl ? 'transparent' : org.color, width: size, height: size, fontSize: size * 0.42 }}>
      {org.iconUrl ? <img src={org.iconUrl} alt="" /> : org.name.trim()[0]?.toUpperCase()}
    </span>
  );
}
