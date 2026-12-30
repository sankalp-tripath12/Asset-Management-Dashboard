import React, { useEffect, useState, useRef, Suspense } from 'react';
import PropTypes from 'prop-types';

//Library Tools
import { makeStyles } from '@material-ui/core/styles';

//Material-UI Components
import DialogTitle from '@material-ui/core/DialogTitle';
import DialogContent from '@material-ui/core/DialogContent';
import Dialog from '@material-ui/core/Dialog';
import Button from '@material-ui/core/Button';
import DialogActions from '@material-ui/core/DialogActions';
import CircularProgress from '@material-ui/core/CircularProgress';

//Other Components
import PDFViewer from '../../General/PDFViewer';
import { apiFetch, apiUrl } from '../../../utils/api';

const FileViewer = React.lazy(() => import('react-file-viewer'));

const useStyles = makeStyles(theme => ({
    downloadLinkContainer: {
        float: "right"
    },
    downloadLinkText: {
        fontSize: "1rem",
        textDecoration: "none",
        color: "#48656b",
        marginLeft: "20px",
        lineHeight: 1
    },
    dialogContent: {
        height: "100%"
    },
    fileViewer: {
        width: "100%"
    }
}));

const FilePreview = ({ file, open, onClose, title, prepend, onFailure }) => {
    const classes = useStyles();

    const [previewObjectURL, setPreviewObjectURL] = useState("");
    const [loading, setLoading] = useState(false);
    const onFailureRef = useRef(onFailure);

    useEffect(() => {
        onFailureRef.current = onFailure;
    }, [onFailure]);

    useEffect(() => {
        if (!open || !file) {
            setPreviewObjectURL("");
            return undefined;
        }

        let cancelled = false;
        let objectUrl = "";
        setLoading(true);

        const targetUrl = apiUrl(`/attachments/${file.link}`);

        apiFetch(targetUrl)
            .then(response => {
                if (!response.ok) {
                    throw new Error(`Preview request failed with status ${response.status}`);
                }
                return response.blob();
            })
            .then(blob => {
                if (cancelled) return;
                objectUrl = window.URL.createObjectURL(blob);
                setPreviewObjectURL(objectUrl);
            })
            .catch(() => {
                if (!cancelled && onFailureRef.current) {
                    onFailureRef.current();
                }
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
            if (objectUrl) {
                window.URL.revokeObjectURL(objectUrl);
            }
        };
    }, [file, open]);

    // Fixes downloaded file naming and attaches Bearer token via apiFetch
    const handleDownloadClick = () => {
        if (!file) return;
        const targetUrl = apiUrl(`/attachments/${file.link}`);
        apiFetch(targetUrl)
            .then(response => {
                if (!response.ok) throw new Error('Download failed');
                return response.blob();
            })
            .then(blob => {
                const url = window.URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = prepend ? `[${prepend}] ${file.filename}` : file.filename;
                document.body.appendChild(a);
                a.click();
                a.remove();
                window.URL.revokeObjectURL(url);
            })
            .catch(() => {
                if (onFailure) onFailure();
            });
    };

    return (
        <Dialog open={open} onClose={onClose} fullWidth className={classes.fileViewerContainer}>
            <DialogTitle>
                <span>{title}</span>
                <div className={classes.downloadLinkContainer}>
                    <Button className={classes.downloadLinkText} variant="text" size="small" onClick={handleDownloadClick}>Download</Button>
                </div>
            </DialogTitle>

            <DialogContent className={classes.dialogContent}>
                {loading && (
                    <div style={{ textAlign: 'center', padding: '24px' }}>
                        <CircularProgress color="secondary" />
                    </div>
                )}
                {
                    !loading && previewObjectURL && (
                        file?.fileType === 'pdf' ?
                            <PDFViewer filepath={previewObjectURL} onError={onFailure} />
                            : file?.fileType && (
                                <Suspense fallback={null}>
                                    <FileViewer
                                        className={classes.fileViewer}
                                        fileType={file ? file.fileType : "jpg"}
                                        filePath={previewObjectURL}
                                        onError={onFailure} />
                                </Suspense>
                            )
                    )
                }

            </DialogContent>

            <DialogActions>
                <Button onClick={onClose} color="primary">Close</Button>
            </DialogActions>
        </Dialog>
    );
};

FilePreview.propTypes = {
    /**
     * An Attachment object
     */
    file: PropTypes.object,
    /**
     * A Boolean determining whether or not the preview dialog is open
     */
    open: PropTypes.bool,
    /**
     * A String to use as the preview dialog title
     */
    title: PropTypes.string,
    /**
     * String to prepend to the downloaded file
     */
    prepend: PropTypes.string,
    /**
     * Handler function to run when the user closes the preview dialog
     */
    onClose: PropTypes.func,
    /**
     * Handler function to run if the file cannot be previewed
     */
    onFailure: PropTypes.func,
};

export default FilePreview;
