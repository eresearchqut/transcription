import type { StorybookConfig } from "@storybook/nextjs";

const config: StorybookConfig = {
  stories: ["../**/*.mdx", "../**/*.stories.@(js|jsx|mjs|ts|tsx)"],
  addons: ["@storybook/addon-docs", "@storybook/addon-a11y"],
  framework: {
    name: "@storybook/nextjs",
    options: {},
  },
  // Storybook loads .env but passes only STORYBOOK_* variables to stories.
  env: (config) => ({
    ...config,
    NEXT_PUBLIC_DMP_URL: process.env.NEXT_PUBLIC_DMP_URL ?? "",
  }),
};
export default config;
