/**
 * Animate UI's animated Lucide icons under the names the app already imports from
 * lucide-react (aliases included), sized like Lucide (24px) by default.
 *
 * At rest they draw exactly like Lucide. They play their animation when a parent
 * triggers it: Button and IconButton wrap their content in `AnimateIcon animateOnHover`,
 * so an icon in a button moves when the button is hovered. Reduced motion keeps them still.
 * Icons Animate UI doesn't have stay on lucide-react.
 */
import * as React from 'react';
import { ArrowDown as AnimatedArrowDown } from '../animate-ui/icons/arrow-down';
import { ArrowLeft as AnimatedArrowLeft } from '../animate-ui/icons/arrow-left';
import { ArrowRight as AnimatedArrowRight } from '../animate-ui/icons/arrow-right';
import { ArrowUp as AnimatedArrowUp } from '../animate-ui/icons/arrow-up';
import { BookmarkPlus as AnimatedBookmarkPlus } from '../animate-ui/icons/bookmark-plus';
import { ChartColumn as AnimatedChartColumn } from '../animate-ui/icons/chart-column';
import { Check as AnimatedCheck } from '../animate-ui/icons/check';
import { ChevronDown as AnimatedChevronDown } from '../animate-ui/icons/chevron-down';
import { ChevronLeft as AnimatedChevronLeft } from '../animate-ui/icons/chevron-left';
import { ChevronRight as AnimatedChevronRight } from '../animate-ui/icons/chevron-right';
import { ChevronUp as AnimatedChevronUp } from '../animate-ui/icons/chevron-up';
import { CircleCheck as AnimatedCircleCheck } from '../animate-ui/icons/circle-check';
import { CircleX as AnimatedCircleX } from '../animate-ui/icons/circle-x';
import { Clock as AnimatedClock } from '../animate-ui/icons/clock';
import { CloudUpload as AnimatedCloudUpload } from '../animate-ui/icons/cloud-upload';
import { Copy as AnimatedCopy } from '../animate-ui/icons/copy';
import { Download as AnimatedDownload } from '../animate-ui/icons/download';
import { Ellipsis as AnimatedEllipsis } from '../animate-ui/icons/ellipsis';
import { ExternalLink as AnimatedExternalLink } from '../animate-ui/icons/external-link';
import { Eye as AnimatedEye } from '../animate-ui/icons/eye';
import { EyeOff as AnimatedEyeOff } from '../animate-ui/icons/eye-off';
import { FilePlus as AnimatedFilePlus } from '../animate-ui/icons/file-plus';
import { FileText as AnimatedFileText } from '../animate-ui/icons/file-text';
import { Folder as AnimatedFolder } from '../animate-ui/icons/folder';
import { FolderOpen as AnimatedFolderOpen } from '../animate-ui/icons/folder-open';
import { Globe as AnimatedGlobe } from '../animate-ui/icons/globe';
import { Info as AnimatedInfo } from '../animate-ui/icons/info';
import { KeyRound as AnimatedKeyRound } from '../animate-ui/icons/key-round';
import { Layers as AnimatedLayers } from '../animate-ui/icons/layers';
import { Link as AnimatedLink } from '../animate-ui/icons/link';
import { Link2 as AnimatedLink2 } from '../animate-ui/icons/link-2';
import { List as AnimatedList } from '../animate-ui/icons/list';
import { LockKeyhole as AnimatedLockKeyhole } from '../animate-ui/icons/lock-keyhole';
import { LockKeyholeOpen as AnimatedLockKeyholeOpen } from '../animate-ui/icons/lock-keyhole-open';
import { Menu as AnimatedMenu } from '../animate-ui/icons/menu';
import { MessageSquareOff as AnimatedMessageSquareOff } from '../animate-ui/icons/message-square-off';
import { Minus as AnimatedMinus } from '../animate-ui/icons/minus';
import { Moon as AnimatedMoon } from '../animate-ui/icons/moon';
import { Palette as AnimatedPalette } from '../animate-ui/icons/palette';
import { PanelLeft as AnimatedPanelLeft } from '../animate-ui/icons/panel-left';
import { PanelRightClose as AnimatedPanelRightClose } from '../animate-ui/icons/panel-right-close';
import { PanelRightOpen as AnimatedPanelRightOpen } from '../animate-ui/icons/panel-right-open';
import { Pause as AnimatedPause } from '../animate-ui/icons/pause';
import { Pencil as AnimatedPencil } from '../animate-ui/icons/pencil';
import { Pin as AnimatedPin } from '../animate-ui/icons/pin';
import { Play as AnimatedPlay } from '../animate-ui/icons/play';
import { Plus as AnimatedPlus } from '../animate-ui/icons/plus';
import { RefreshCw as AnimatedRefreshCw } from '../animate-ui/icons/refresh-cw';
import { Rocket as AnimatedRocket } from '../animate-ui/icons/rocket';
import { RotateCcw as AnimatedRotateCcw } from '../animate-ui/icons/rotate-ccw';
import { Route as AnimatedRoute } from '../animate-ui/icons/route';
import { Save as AnimatedSave } from '../animate-ui/icons/save';
import { Search as AnimatedSearch } from '../animate-ui/icons/search';
import { Send as AnimatedSend } from '../animate-ui/icons/send';
import { SendHorizontal as AnimatedSendHorizontal } from '../animate-ui/icons/send-horizontal';
import { Settings as AnimatedSettings } from '../animate-ui/icons/settings';
import { ShieldCheck as AnimatedShieldCheck } from '../animate-ui/icons/shield-check';
import { SlidersHorizontal as AnimatedSlidersHorizontal } from '../animate-ui/icons/sliders-horizontal';
import { Sparkles as AnimatedSparkles } from '../animate-ui/icons/sparkles';
import { Sun as AnimatedSun } from '../animate-ui/icons/sun';
import { Terminal as AnimatedTerminal } from '../animate-ui/icons/terminal';
import { Timer as AnimatedTimer } from '../animate-ui/icons/timer';
import { Trash2 as AnimatedTrash2 } from '../animate-ui/icons/trash-2';
import { TriangleAlert as AnimatedTriangleAlert } from '../animate-ui/icons/triangle-alert';
import { Unplug as AnimatedUnplug } from '../animate-ui/icons/unplug';
import { Upload as AnimatedUpload } from '../animate-ui/icons/upload';
import { WandSparkles as AnimatedWandSparkles } from '../animate-ui/icons/wand-sparkles';
import { WifiOff as AnimatedWifiOff } from '../animate-ui/icons/wifi-off';
import { X as AnimatedX } from '../animate-ui/icons/x';
import { Zap as AnimatedZap } from '../animate-ui/icons/zap';

/** Lucide's default size (Animate UI's is 28). A caller's `size` or `size-*` class still wins. */
function lucideSized<P extends { size?: number }>(Icon: React.ComponentType<P>, name: string, clip = false): React.FC<P> {
  // `clip`: the send icons fly out of their box and back in; keep that inside the icon's
  // own square so the plane never crosses the button's label.
  const Sized: React.FC<P> = (props) => {
    const style = (props as { style?: object }).style;
    return <Icon size={24} {...props} {...(clip ? { style: { overflow: 'hidden', ...style } } : {})} />;
  };
  Sized.displayName = name;
  return Sized;
}

export const ArrowDown = lucideSized(AnimatedArrowDown, 'ArrowDown');
export const ArrowLeft = lucideSized(AnimatedArrowLeft, 'ArrowLeft');
export const ArrowRight = lucideSized(AnimatedArrowRight, 'ArrowRight');
export const ArrowUp = lucideSized(AnimatedArrowUp, 'ArrowUp');
export const BookmarkPlus = lucideSized(AnimatedBookmarkPlus, 'BookmarkPlus');
export const ChartColumn = lucideSized(AnimatedChartColumn, 'ChartColumn');
export const Check = lucideSized(AnimatedCheck, 'Check');
export const ChevronDown = lucideSized(AnimatedChevronDown, 'ChevronDown');
export const ChevronLeft = lucideSized(AnimatedChevronLeft, 'ChevronLeft');
export const ChevronRight = lucideSized(AnimatedChevronRight, 'ChevronRight');
export const ChevronUp = lucideSized(AnimatedChevronUp, 'ChevronUp');
export const CircleCheck = lucideSized(AnimatedCircleCheck, 'CircleCheck');
export const CircleX = lucideSized(AnimatedCircleX, 'CircleX');
export const Clock = lucideSized(AnimatedClock, 'Clock');
export const CloudUpload = lucideSized(AnimatedCloudUpload, 'CloudUpload');
export const Copy = lucideSized(AnimatedCopy, 'Copy');
export const Download = lucideSized(AnimatedDownload, 'Download');
export const Ellipsis = lucideSized(AnimatedEllipsis, 'Ellipsis');
export const ExternalLink = lucideSized(AnimatedExternalLink, 'ExternalLink');
export const Eye = lucideSized(AnimatedEye, 'Eye');
export const EyeOff = lucideSized(AnimatedEyeOff, 'EyeOff');
export const FilePlus = lucideSized(AnimatedFilePlus, 'FilePlus');
export const FileText = lucideSized(AnimatedFileText, 'FileText');
export const Folder = lucideSized(AnimatedFolder, 'Folder');
export const FolderOpen = lucideSized(AnimatedFolderOpen, 'FolderOpen');
export const Globe = lucideSized(AnimatedGlobe, 'Globe');
export const Info = lucideSized(AnimatedInfo, 'Info');
export const KeyRound = lucideSized(AnimatedKeyRound, 'KeyRound');
export const Layers = lucideSized(AnimatedLayers, 'Layers');
export const Link = lucideSized(AnimatedLink, 'Link');
export const Link2 = lucideSized(AnimatedLink2, 'Link2');
export const List = lucideSized(AnimatedList, 'List');
export const LockKeyhole = lucideSized(AnimatedLockKeyhole, 'LockKeyhole');
export const LockKeyholeOpen = lucideSized(AnimatedLockKeyholeOpen, 'LockKeyholeOpen');
export const Menu = lucideSized(AnimatedMenu, 'Menu');
export const MessageSquareOff = lucideSized(AnimatedMessageSquareOff, 'MessageSquareOff');
export const Minus = lucideSized(AnimatedMinus, 'Minus');
export const Moon = lucideSized(AnimatedMoon, 'Moon');
export const Palette = lucideSized(AnimatedPalette, 'Palette');
export const PanelLeft = lucideSized(AnimatedPanelLeft, 'PanelLeft');
export const PanelRightClose = lucideSized(AnimatedPanelRightClose, 'PanelRightClose');
export const PanelRightOpen = lucideSized(AnimatedPanelRightOpen, 'PanelRightOpen');
export const Pause = lucideSized(AnimatedPause, 'Pause');
export const Pencil = lucideSized(AnimatedPencil, 'Pencil');
export const Pin = lucideSized(AnimatedPin, 'Pin');
export const Play = lucideSized(AnimatedPlay, 'Play');
export const Plus = lucideSized(AnimatedPlus, 'Plus');
export const RefreshCw = lucideSized(AnimatedRefreshCw, 'RefreshCw');
export const Rocket = lucideSized(AnimatedRocket, 'Rocket');
export const RotateCcw = lucideSized(AnimatedRotateCcw, 'RotateCcw');
export const Route = lucideSized(AnimatedRoute, 'Route');
export const Save = lucideSized(AnimatedSave, 'Save');
export const Search = lucideSized(AnimatedSearch, 'Search');
export const Send = lucideSized(AnimatedSend, 'Send', true);
export const SendHorizontal = lucideSized(AnimatedSendHorizontal, 'SendHorizontal', true);
export const Settings = lucideSized(AnimatedSettings, 'Settings');
export const ShieldCheck = lucideSized(AnimatedShieldCheck, 'ShieldCheck');
export const SlidersHorizontal = lucideSized(AnimatedSlidersHorizontal, 'SlidersHorizontal');
export const Sparkles = lucideSized(AnimatedSparkles, 'Sparkles');
export const Sun = lucideSized(AnimatedSun, 'Sun');
export const Terminal = lucideSized(AnimatedTerminal, 'Terminal');
export const Timer = lucideSized(AnimatedTimer, 'Timer');
export const Trash2 = lucideSized(AnimatedTrash2, 'Trash2');
export const TriangleAlert = lucideSized(AnimatedTriangleAlert, 'TriangleAlert');
export const Unplug = lucideSized(AnimatedUnplug, 'Unplug');
export const Upload = lucideSized(AnimatedUpload, 'Upload');
export const WandSparkles = lucideSized(AnimatedWandSparkles, 'WandSparkles');
export const WifiOff = lucideSized(AnimatedWifiOff, 'WifiOff');
export const X = lucideSized(AnimatedX, 'X');
export const Zap = lucideSized(AnimatedZap, 'Zap');

// lucide-react's older names for the same drawings.
export const XCircle = CircleX;
export const BarChart3 = ChartColumn;
export const Wand2 = WandSparkles;
export const AlertTriangle = TriangleAlert;
export const MoreHorizontal = Ellipsis;
export const CheckCircle2 = CircleCheck;
export const UploadCloud = CloudUpload;
