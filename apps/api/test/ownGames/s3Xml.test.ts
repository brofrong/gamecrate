// Разбор ответов S3 multipart на образцах из документации AWS (RustFS отвечает так же).
import { describe, expect, it } from "bun:test";
import {
  completeBody,
  parseCreateUpload,
  parseListParts,
  parseListUploads,
  s3ErrorCode,
  xmlValues,
} from "../../src/ownGames/s3Xml";

const listPartsPage = `<?xml version="1.0" encoding="UTF-8"?>
<ListPartsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Bucket>cg-own-games</Bucket>
  <Key>packages/1900000000/v1.tar.gz</Key>
  <UploadId>u1</UploadId>
  <PartNumberMarker>0</PartNumberMarker>
  <NextPartNumberMarker>2</NextPartNumberMarker>
  <MaxParts>2</MaxParts>
  <IsTruncated>true</IsTruncated>
  <Part>
    <PartNumber>1</PartNumber>
    <LastModified>2026-12-14T10:00:00.000Z</LastModified>
    <ETag>&quot;7778aef83f66abc1fa1e8477f296d394&quot;</ETag>
    <Size>67108864</Size>
  </Part>
  <Part>
    <PartNumber>2</PartNumber>
    <LastModified>2026-12-14T10:01:00.000Z</LastModified>
    <ETag>"aaaaef83f66abc1fa1e8477f296d394"</ETag>
    <Size>1024</Size>
  </Part>
</ListPartsResult>`;

const listUploadsPage = `<?xml version="1.0" encoding="UTF-8"?>
<ListMultipartUploadsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Bucket>cg-own-games</Bucket>
  <KeyMarker></KeyMarker>
  <UploadIdMarker></UploadIdMarker>
  <NextKeyMarker>packages/2/b.zip</NextKeyMarker>
  <NextUploadIdMarker>u-b</NextUploadIdMarker>
  <MaxUploads>2</MaxUploads>
  <IsTruncated>true</IsTruncated>
  <Upload>
    <Key>packages/1/a&amp;b.tar.gz</Key>
    <UploadId>u-a</UploadId>
    <Initiator><ID>arn:aws:iam::1:user/x</ID><DisplayName>x</DisplayName></Initiator>
    <Owner><ID>1</ID><DisplayName>x</DisplayName></Owner>
    <StorageClass>STANDARD</StorageClass>
    <Initiated>2026-12-12T08:00:00.000Z</Initiated>
  </Upload>
  <Upload>
    <Key>packages/2/b.zip</Key>
    <UploadId>u-b</UploadId>
    <Initiated>2026-12-14T08:00:00.000Z</Initiated>
  </Upload>
</ListMultipartUploadsResult>`;

describe("s3Xml", () => {
  it("xmlValues takes every element with exactly that name", () => {
    expect(xmlValues(listUploadsPage, "UploadId")).toEqual(["u-a", "u-b"]);
    expect(xmlValues(listUploadsPage, "UploadIdMarker")).toEqual([""]);
    expect(xmlValues(listUploadsPage, "Upload")).toHaveLength(2);
    expect(xmlValues(listUploadsPage, "Missing")).toEqual([]);
  });

  it("reads the upload id of CreateMultipartUpload", () => {
    expect(
      parseCreateUpload(`<?xml version="1.0" encoding="UTF-8"?>
<InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Bucket>cg-own-games</Bucket><Key>packages/1/v.zip</Key><UploadId>VXBsb2FkIElE</UploadId>
</InitiateMultipartUploadResult>`),
    ).toBe("VXBsb2FkIElE");
    expect(parseCreateUpload("<Other/>")).toBeUndefined();
  });

  it("parses a truncated ListParts page with its next marker", () => {
    expect(parseListParts(listPartsPage)).toEqual({
      parts: [
        { n: 1, size: 67108864, etag: '"7778aef83f66abc1fa1e8477f296d394"' },
        { n: 2, size: 1024, etag: '"aaaaef83f66abc1fa1e8477f296d394"' },
      ],
      isTruncated: true,
      nextPartNumberMarker: "2",
    });
  });

  it("parses the last ListParts page", () => {
    const page = parseListParts(
      `<ListPartsResult><IsTruncated>false</IsTruncated></ListPartsResult>`,
    );
    expect(page).toEqual({
      parts: [],
      isTruncated: false,
      nextPartNumberMarker: undefined,
    });
  });

  it("parses ListMultipartUploads with entities and next markers", () => {
    const page = parseListUploads(listUploadsPage);
    expect(page.uploads).toEqual([
      {
        key: "packages/1/a&b.tar.gz",
        uploadId: "u-a",
        initiated: new Date("2026-12-12T08:00:00.000Z"),
      },
      {
        key: "packages/2/b.zip",
        uploadId: "u-b",
        initiated: new Date("2026-12-14T08:00:00.000Z"),
      },
    ]);
    expect(page.isTruncated).toBe(true);
    expect(page.nextKeyMarker).toBe("packages/2/b.zip");
    expect(page.nextUploadIdMarker).toBe("u-b");
  });

  it("builds CompleteMultipartUpload with parts in ascending order", () => {
    const body = completeBody([
      { n: 3, etag: '"c"' },
      { n: 1, etag: '"a&1"' },
      { n: 2, etag: '"b"' },
    ]);
    expect(xmlValues(body, "PartNumber")).toEqual(["1", "2", "3"]);
    expect(body).toContain("<ETag>&quot;a&amp;1&quot;</ETag>");
    expect(body.startsWith("<CompleteMultipartUpload")).toBe(true);
  });

  it("reads the S3 error code", () => {
    expect(
      s3ErrorCode(
        "<Error><Code>NoSuchUpload</Code><Message>gone</Message></Error>",
      ),
    ).toBe("NoSuchUpload");
    expect(s3ErrorCode(listPartsPage)).toBeUndefined();
  });
});
