import { Image, View } from "react-native";
import type { MobileSample } from "../samples";
import { Copy, Heading, Panel, ui } from "./ui";

export function SamplePages({
  sample,
  pageNumbers,
}: {
  sample: MobileSample;
  pageNumbers?: number[];
}) {
  return (
    <View>
      {sample.pages
        .filter((page) => !pageNumbers || pageNumbers.includes(page.pageNumber))
        .map((page) => (
          <Panel key={page.pageNumber}>
            <Heading level={3}>元資料 {page.pageNumber}ページ</Heading>
            <Image
              testID={`sample-page-image-${page.pageNumber}`}
              source={page.imageAsset}
              accessibilityLabel={`${sample.title}の元資料${page.pageNumber}ページ。下に同じ原文を表示します。`}
              resizeMode="contain"
              style={{
                width: "100%",
                // Clear the bundled asset's intrinsic height before applying its ratio.
                height: undefined,
                aspectRatio: page.width / page.height,
                backgroundColor: "#FFF",
              }}
            />
            <Copy style={ui.note}>
              {sample.format === "PDF"
                ? "同梱PDFから事前生成したページ画像です。"
                : "同梱した合成画像です。"}
            </Copy>
            <View style={ui.quote}>
              <Copy selectable>{page.evidenceText}</Copy>
            </View>
          </Panel>
        ))}
    </View>
  );
}
