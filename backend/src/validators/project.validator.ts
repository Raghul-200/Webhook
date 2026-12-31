import { z } from "zod";

const domain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => value.replace(/^https?:\/\//, "").replace(/\/$/, ""))
  .refine(
    (value) => value === "localhost" || z.regexes.domain.test(value),
    "Enter a domain like example.com without a path or port.",
  );

const endpoint = z
  .string()
  .trim()
  .max(2048)
  .transform((value, ctx) => {
    const url = URL.parse(value);
    if (
      !url ||
      !/^https?:\/\/[^/\s]/i.test(value) ||
      /[\s#\\]/.test(value) ||
      url.username ||
      url.password ||
      url.href.length > 2048
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Enter an HTTP or HTTPS endpoint without credentials or a fragment.",
      });
      return z.NEVER;
    }
    return url.href;
  });

export const projectInput = z.object({
  organizationName: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((name) => !name.includes("\0")),
  domain,
  endpoints: z
    .array(endpoint)
    .min(1)
    .max(10)
    .refine(
      (urls) => new Set(urls).size === urls.length,
      "Each endpoint must be unique.",
    ),
});
export type ProjectInput = z.infer<typeof projectInput>;
