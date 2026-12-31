import { expect, test } from "bun:test";
import { createServer } from "node:http";
import { cleanupWebProcesses, scratchProject, spawnWeb } from "../test/web-e2e-fixture.js";
import { cleanupWebUiPages, launchChrome, openInspectionApi, openTestPage } from "./web-ui-fixture.js";

test("the web UI sends prose only from the concept dialog and reopens saved tags", async () => {
  const requests: string[][] = [];
  const paths: (string | undefined)[] = [];
  const server = createServer(async (request, response) => {
    paths.push(request.url);
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body).input as string[];
    requests.push(input);
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      model: "uce-gemma", revision: "fixture",
      data: input.map((text, index) => ({ index, concepts: [
        { id: 1, label: "Birds", score: 0.96, category: "semantic" },
        ...text.includes("robin") ? Array.from({ length: 110 }, (_, id) => ({ id: id + 2, label: "Topic " + id, score: 0.85 })) : []
      ] }))
    }));
  });
  const browser = await launchChrome();
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing concept server address.");
    const project = await scratchProject();
    const web = await spawnWeb(["--data", project.dataDir, "--port", "0", "--no-open"], project.env);
    const api = await openInspectionApi(web);
    const { id } = await api.createStory("North Light");
    const other = await api.createNode(id, { parentId: null, text: "A robin sang." });
    await api.createNode(id, { parentId: null, text: "The gull flew." });
    const page = await openTestPage(browser);
    page.setDefaultTimeout(8000);
    await page.goto(web.url);
    await page.getByRole("button", { name: /^Settings \(,\)/ }).click();
    await page.getByRole("group", { name: "Settings view" }).getByRole("button", { name: "Advanced" }).click();
    const toggle = page.getByRole("group", { name: "Enable concept tags" }).getByRole("button", { name: "On", exact: true });
    expect(await toggle.isDisabled()).toBeTrue();
    const url = page.getByLabel("Concept endpoint", { exact: true });
    await url.fill("ftp://example.org/v1/concepts");
    expect(await toggle.isDisabled()).toBeTrue();
    await url.fill("http://example.org/v1/concepts");
    expect(await toggle.isDisabled()).toBeFalse();
    await url.fill(`http://127.0.0.1:${address.port}/v1/concepts/`);
    await toggle.click();
    const changes = page.getByRole("region", { name: "Settings changes" });
    await changes.getByRole("button", { name: "Save", exact: true }).click();
    await changes.waitFor({ state: "hidden" });
    await page.evaluate(id => { location.hash = "#/story/" + id; }, id);
    await page.getByRole("heading", { name: "North Light" }).waitFor();
    const dialog = page.getByRole("dialog", { name: "Concept tags" });
    async function openTags() {
      await page.getByText("The gull flew.", { exact: true }).first().click();
      await page.keyboard.press(":");
      await page.getByRole("dialog", { name: "Command palette" }).waitFor();
      await page.keyboard.type("concept tags");
      await page.keyboard.press("Enter");
      await dialog.waitFor();
    }
    await openTags();
    const analyze = dialog.getByRole("button", { name: "Analyze current line" });
    await analyze.waitFor();
    expect(requests).toHaveLength(0);
    await api.renameStory(id, "North Shore");
    await analyze.click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("heading", { name: "North Shore" }).waitFor();
    expect(requests).toHaveLength(0);
    await openTags();
    await analyze.waitFor();
    await analyze.click();
    const birds = dialog.getByRole("button", { name: /Birds/ });
    await birds.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await page.getByText("Birds").count()).toBe(0);
    await openTags();
    await birds.click();
    const directory = process.env.AI_1667_WEB_UI_SCREENSHOTS;
    if (directory) {
      await dialog.screenshot({ path: `${directory}/web-concept-tags.png` });
      await page.setViewportSize({ width: 390, height: 844 });
      await dialog.screenshot({ path: `${directory}/web-concept-tags-mobile.png` });
    }
    await dialog.getByRole("button", { name: /Part 1 .*The gull flew/ }).click();
    await dialog.waitFor({ state: "hidden" });
    expect(requests).toEqual([["The gull flew."]]);
    expect(paths).toEqual(["/v1/concepts/"]);
    await openTags();
    await dialog.getByLabel("Take to analyze").selectOption(other.path[0]!.id);
    await dialog.getByRole("button", { name: "Analyze selected take" }).click();
    await dialog.getByRole("button", { name: /Birds.*2 passages/ }).waitFor();
    expect(requests).toEqual([["The gull flew."], ["A robin sang."]]);
    await dialog.getByRole("button", { name: "Next", exact: true }).click();
    await dialog.getByRole("button", { name: /Topic 99 / }).waitFor();
    await dialog.getByLabel("Filter concept tags").fill("Birds");
    await birds.waitFor();
    expect(await dialog.getByRole("button", { name: "Next", exact: true }).count()).toBe(0);
    await page.evaluate(() => { location.hash = "#/"; });
    await dialog.waitFor({ state: "hidden" });
    expect(requests).toHaveLength(2);
  } finally {
    await cleanupWebUiPages();
    await cleanupWebProcesses();
    await browser.close();
    server.close();
  }
});
