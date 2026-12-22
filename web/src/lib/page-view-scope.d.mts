export type PageViewScopeUser = { platformRole?: string | null } | null | undefined;

export function isPublicContentPage(pathname: string): boolean;
export function shouldCountPublicView(
  pathname: string,
  user: PageViewScopeUser,
  authLoading: boolean,
): boolean;
