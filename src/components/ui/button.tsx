import { Button as ButtonPrimitive } from "@base-ui/react/button";
import type { ComponentProps, ReactNode } from "react";

const variants = {
  default: "btn",
  secondary: "btn soft",
  ghost: "btn",
  destructive: "btn primary",
} as const;

export type ButtonVariant = keyof typeof variants;

export function Button({
  label,
  variant = "ghost",
  className = "",
  children,
  ...props
}: ComponentProps<typeof ButtonPrimitive> & {
  label: string;
  variant?: ButtonVariant;
  children: ReactNode;
}) {
  return (
    <ButtonPrimitive
      type="button"
      aria-label={label}
      title={label}
      data-slot="button"
      className={`${variants[variant]} ${className}`.trim()}
      {...props}
    >
      {children}
    </ButtonPrimitive>
  );
}
