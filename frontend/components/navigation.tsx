import { type AnchorHTMLAttributes } from "react";
import { Link as RouterLink, useLocation, useNavigate } from "react-router";

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  href: string;
};

// Envoltorio sobre React Router con la misma API que usaban las páginas (`href`).
export function Link({ href, ...rest }: LinkProps) {
  return <RouterLink to={href} {...rest} />;
}

export function useRouter() {
  const navigate = useNavigate();
  return {
    push: (href: string) => navigate(href),
    replace: (href: string) => navigate(href, { replace: true }),
    // Sin datos de servidor que volver a pedir: las páginas consultan al montarse.
    refresh: () => {},
  };
}

export function usePathname(): string {
  return useLocation().pathname;
}
