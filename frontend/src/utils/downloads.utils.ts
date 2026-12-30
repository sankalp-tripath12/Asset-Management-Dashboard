import { Attachment } from "../types";
import { apiFetch, apiUrl } from "./api";
const JSZip = require('jszip');

/**
 * Downloads an array of Attachment objects as a zip file
 * 
 * @param files array of Attachment objects to download
 * @param folderName the name of the folder to zip (i.e. the name of the final zip file)
 * @returns whether or not the download operation succeeded
 */
export const downloadAsZip = async (files: Attachment[], folderName: string): Promise<boolean> => {
    try {
        const zipFile = new JSZip();
        const urls = files.map(file => apiUrl(`/attachments/${file.link}`));
        const blobs = await Promise.all(
            urls.map(async url => {
                const response = await apiFetch(url);
                if (!response.ok) {
                    throw new Error(`Attachment download failed (${response.status})`);
                }
                const blob = await response.blob();
                return blob.arrayBuffer();
            })
        );

        for (let i = 0; i < blobs.length; i++) {
            zipFile.file(files[i].filename, blobs[i]);
        }

        const finalFile = await zipFile.generate({ type: "blob" });
        const url = window.URL.createObjectURL(finalFile);
        const a = document.createElement('a');
        a.href = url;
        a.download = folderName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);

        return true;
    } catch (err) {
        console.log(err);
        return false;
    }
};
