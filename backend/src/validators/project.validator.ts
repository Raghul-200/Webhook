import { z } from "zod";
import { parseTarget, verificationDomain } from "../../../shared/targets.js";

const endpoint = z.string().transform((value, ctx) => {
  try {
    return parseTarget(value).url.href;
  } catch (error) {
    ctx.addIssue({ code: "custom", message: (error as Error).message });
    return z.NEVER;
  }
});

export const projectInput = z
  .object({
    organizationName: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((name) => !name.includes("\0")),
    domain: z.string().nullish(),
    endpoints: z
      .array(endpoint)
      .min(1)
      .max(10)
      .refine(
        (urls) => new Set(urls).size === urls.length,
        "Each endpoint must be unique.",
      ),
  })
  .transform(({ domain, ...input }, ctx) => {
    try {
      return { ...input, domain: verificationDomain(domain, input.endpoints) };
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message: (error as Error).message,
        path: ["domain"],
      });
      return z.NEVER;
    }
  });
export type ProjectInput = z.infer<typeof projectInput>;
// Omitted patch fields retain their values. Explicit null or blank clears a domain.
export const projectPatch = z
  .strictObject({
    organizationName: z.string().optional(),
    domain: z.string().nullish(),
    endpoints: z.array(z.string()).optional(),
  })
  .refine((value) => Object.keys(value).length > 0);
