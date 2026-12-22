import {
  Component,
  Input,
  SimpleChanges,
  ViewEncapsulation,
  Renderer2,
  AfterViewInit,
  ElementRef,
  OnChanges,
  OnDestroy,
  ViewChild,
  ContentChild,
  OnInit,
  ChangeDetectionStrategy
} from '@angular/core';
import {
    clamp,
    coerceBooleanProperty,
    coerceNumberProperty,
    cssUnit,
    isNumber
} from '../common/util';
import { NgxGaugeLabel, NgxGaugeValue, NgxGaugePrepend, NgxGaugeAppend } from './gauge-directives';

const DEFAULTS = {
    MIN: 0,
    MAX: 100,
    TYPE: 'arch',
    THICK: 4,
    FOREGROUND_COLOR: 'rgba(0, 150, 136, 1)',
    BACKGROUND_COLOR: 'rgba(0, 0, 0, 0.1)',
    CAP: 'butt',
    SIZE: 200
};

export type NgxGaugeType = 'full' | 'arch' | 'semi';
export type NgxGaugeCap = 'round' | 'butt';

export interface NgxGaugeThreshold {
    color?: string;
    backgroundColor?: string;
    bgOpacity?: number;
}

export type NgxGaugeThresholds = Record<string, NgxGaugeThreshold>;

export interface NgxGaugeMarker {
    color?: string;
    type?: 'line' | 'triangle';
    size?: number;
    label?: string;
    font?: string;
    /**
     * Issue #123 / #145: color used for the marker's label text. Defaults
     * to `color` (the marker's stroke/fill color) when omitted, so labels
     * are visible on dark themes and don't inherit a stale `fillStyle`
     * from a previously drawn marker.
     */
    labelColor?: string;
}

export type NgxGaugeMarkers = Record<string, NgxGaugeMarker>;

@Component({
    selector: 'ngx-gauge',
    templateUrl: 'gauge.html',
    styleUrls: ['gauge.css'],
    host: {
        'role': 'slider',
        'aria-readonly': 'true',
        '[class.ngx-gauge-meter]': 'true',
        '[attr.aria-valuemin]': 'min',
        '[attr.aria-valuemax]': 'max',
        '[attr.aria-valuenow]': 'value',
        '[attr.aria-label]': 'ariaLabel',
        '[attr.aria-labelledby]': 'ariaLabelledby'
    },
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class NgxGauge implements AfterViewInit, OnChanges, OnDestroy, OnInit {

    @ViewChild('canvas', { static: true }) _canvas: ElementRef;
    @ViewChild('rLabel', { static: true }) _label: ElementRef;
    @ViewChild('reading', { static: true }) _reading: ElementRef;

    @ContentChild(NgxGaugeLabel) _labelChild: NgxGaugeLabel;
    @ContentChild(NgxGaugePrepend) _prependChild: NgxGaugePrepend;
    @ContentChild(NgxGaugeAppend) _appendChild: NgxGaugeAppend;
    @ContentChild(NgxGaugeValue) _valueDisplayChild: NgxGaugeValue;

    private _size: number = DEFAULTS.SIZE;
    private _min: number = DEFAULTS.MIN;
    private _max: number = DEFAULTS.MAX;
    private _animate: boolean = true;
    private _margin: number = 0;

    private _initialized: boolean = false;
    private _context: CanvasRenderingContext2D;
    private _animationRequestID: number = 0;

    @Input('aria-label') ariaLabel: string = '';

    @Input('aria-labelledby') ariaLabelledby: string | null = null;

    @Input()
    get size(): number { return this._size; }
    set size(value: number) {
        this._size = coerceNumberProperty(value);
    }

    @Input()
    get margin(): number { return this._margin; }
    set margin(value: number) {
        this._margin = coerceNumberProperty(value);
    }

    @Input()
    get min(): number { return this._min; }
    set min(value: number) {
        this._min = coerceNumberProperty(value, DEFAULTS.MIN);
    }
    @Input()
    get animate(): boolean { return this._animate; }
    set animate(value) {
        this._animate = coerceBooleanProperty(value);
    }

    @Input()
    get max(): number { return this._max; }
    set max(value: number) {
        this._max = coerceNumberProperty(value, DEFAULTS.MAX);
    }

    @Input() type: NgxGaugeType = DEFAULTS.TYPE as NgxGaugeType;

    @Input() cap: NgxGaugeCap = DEFAULTS.CAP as NgxGaugeCap;

    @Input() thick: number = DEFAULTS.THICK;

    @Input() label: string;

    @Input() append: string;

    @Input() prepend: string;

    @Input() foregroundColor: string = DEFAULTS.FOREGROUND_COLOR;

    private _foregroundGradient: boolean = false;

    /**
     * Issue #61: blend the `thresholds` colors into a gradient instead of
     * switching color at each threshold. Each threshold's color sits exactly
     * at its key on the scale, so the color at the tip of the bar follows
     * the thresholds. Needs at least two thresholds with a `color`.
     */
    @Input()
    get foregroundGradient(): boolean { return this._foregroundGradient; }
    set foregroundGradient(value: boolean) {
        this._foregroundGradient = coerceBooleanProperty(value);
    }

    @Input() backgroundColor: string = DEFAULTS.BACKGROUND_COLOR;

    // { "40" : { color: "green", bgOpacity: .2 }, ... }
    @Input() thresholds: NgxGaugeThresholds = Object.create(null);

    // { "25": { color: '#ccc', type: 'line', size: 8, label: "25 lbs" }, ... }
    @Input() markers: NgxGaugeMarkers = Object.create(null);

    private _value: number = 0;

    @Input()
    get value() { return this._value; }
    set value(val: number) {
        this._value = coerceNumberProperty(val);
    }

    @Input() duration: number = 1200;

    /** keep track of previous value in case of negative numbers or mistypes */
    private _oldChangeVal: number;

    constructor(private _elementRef: ElementRef, private _renderer: Renderer2) { }

    ngOnInit() {
        // if markers are to be added, but no margin specified then here we add 10 px.
        if (this.markers && Object.keys(this.markers).length > 0 && !this._margin) this._margin = 10;
    }

    ngOnChanges(changes: SimpleChanges) {
        const isCanvasPropertyChanged = changes['thick'] || changes['type'] || changes['cap'] || changes['size'];
        const isDataChanged = changes['value'] || changes['min'] || changes['max'];
        // Issues #97 / #151: a change to one of these inputs must refresh the
        // canvas. They were previously ignored by ngOnChanges. `thresholds`
        // and `markers` reactivity is identity-based — consumers must replace
        // the object reference, not mutate it in place (consistent with
        // Angular's OnChanges semantics).
        const isVisualOnlyChanged =
            changes['foregroundColor']
            || changes['foregroundGradient']
            || changes['backgroundColor']
            || changes['thresholds']
            || changes['markers'];

        if (this._initialized) {
            // Issue #150 Bug 2: when min or max changes, reset _oldChangeVal so
            // the next _create computes previousProgress in the *new* (min, max)
            // regime instead of carrying stale displacement from the old one.
            if (changes['min'] || changes['max']) {
                this._oldChangeVal = this.value;
            }

            if (isDataChanged) {
                let nv;
                if (changes['value']) {
                    nv = Number(changes['value'].currentValue);
                    nv = isNaN(nv) ? 0 : nv;
                    const prevVal = Number(changes['value'].previousValue);
                    this._oldChangeVal = isNaN(prevVal) ? this._oldChangeVal : prevVal;
                }
                this._update(nv, this._oldChangeVal);
            } else if (isVisualOnlyChanged) {
                // Color / threshold / marker only changes: redraw
                // synchronously so theme switches don't re-run the entry
                // animation.
                this._redraw();
            }
            if (isCanvasPropertyChanged) {
                this._destroy();
                this._init();
            }
        }
    }

    private _updateSize() {
        // Issues #13 / #156: scale the canvas backing store by
        // window.devicePixelRatio so the gauge renders crisply on high-DPR
        // (Retina) displays. The inline CSS keeps the unscaled width/height
        // so layout is unchanged; ctx.setTransform(dpr,...) means the
        // drawing routines below can keep working in CSS-pixel coordinates.
        const dpr = window.devicePixelRatio || 1;
        const w = this._getWidth();
        const h = this._getCanvasHeight();
        this._renderer.setStyle(this._elementRef.nativeElement, 'width', cssUnit(w));
        this._renderer.setStyle(this._elementRef.nativeElement, 'height', cssUnit(h));
        const canvas = this._canvas.nativeElement as HTMLCanvasElement;
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        if (this._context) {
            // Setting canvas.width/height resets the transform, so apply the
            // CSS-pixel scale here (after sizing) on every (re)init.
            this._context.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        this._renderer.setStyle(this._label.nativeElement,
            'transform', 'translateY(' + (this.size / 3 * 2 - this.size / 13 / 4) + 'px)');
        this._renderer.setStyle(this._reading.nativeElement,
            'transform', 'translateY(' + (this.size / 2 - this.size * 0.22 / 2) + 'px)');
    }

    ngAfterViewInit() {
        if (this._canvas) {
            this._init();
        }
    }

    ngOnDestroy() {
        this._destroy();
    }

    private _getBounds(type: NgxGaugeType) {
        let head, tail, start, end;
        if (type == 'semi') {
            head = Math.PI;
            tail = 2 * Math.PI;
            start = 180;
            end = 360;
        } else if (type == 'full') {
            head = 1.5 * Math.PI;
            tail = 3.5 * Math.PI;
            start = 270;
            end = start + 360;
        } else if (type === 'arch') {
            head = 0.8 * Math.PI;
            tail = 2.2 * Math.PI;
            start = 180 - (0.2 * 180);
            end = 360 + (0.2 * 180);
        }
        return { head, tail, start, end };
    }

    private _drawShell(start: number, middle: number, tail: number, color: string | CanvasGradient) {
        const center = this._getCenter(),
            radius = this._getRadius();

        if (this._initialized) {
            this._clear();
            this._drawMarkersAndTicks();

            const ranges = this._getBackgroundColorRanges();

            this._context.lineWidth = this.thick;

            if (ranges && ranges.length > 0) {
                // if background color is not specified then use default background, unless opacity is provided in which case use the color
                // and opactity against color, to form the background color.
                this._context.lineCap = 'butt'
                for(let i = 0; i < ranges.length; ++i) {
                    const r = ranges[i];
                    this._context.beginPath();
                    this._context.strokeStyle = r.backgroundColor ? r.backgroundColor : (r.bgOpacity) ? r.color : this.backgroundColor;
                    if (r.bgOpacity !== undefined && r.bgOpacity !== null) {
                        this._context.globalAlpha = r.bgOpacity;
                    }
                    this._context.arc(center.x, center.y, radius, this._getDisplacement(r.start),this._getDisplacement(r.end), false);
                    this._context.stroke();
                    this._context.globalAlpha = 1;
                }
                // Issue #127: when cap='round' is requested together with
                // thresholds, the per-segment loop above must use 'butt' so
                // inner joints stay clean. Restore the rounded outer ends by
                // stroking a tiny arc with lineCap='round' at the very start
                // of the first range and the very end of the last range. The
                // round cap protrudes a half-linewidth past the endpoint —
                // exactly the look users get without thresholds.
                if (this.cap === 'round') {
                    this._context.lineCap = 'round';
                    this._drawThresholdEndCap(center.x, center.y, radius, ranges[0], 'start');
                    this._drawThresholdEndCap(center.x, center.y, radius, ranges[ranges.length - 1], 'end');
                }
            } else {
                this._context.lineCap = this.cap;
                this._context.beginPath();
                this._context.strokeStyle = this.backgroundColor;
                this._context.arc(center.x, center.y, radius, start, tail, false);
                this._context.stroke();
            }
            this._drawFill(start, middle, tail, color);
        }
    }

    private _drawFill(start: number, middle: number, tail: number, color: string | CanvasGradient) {
        const center = this._getCenter(),
            radius = this._getRadius();

        this._context.lineCap = this.cap;
        this._context.lineWidth = this.thick;

        middle = Math.max(middle, start); // never below 0%
        middle = Math.min(middle, tail); // never exceed 100%

        // Issue #150 Bug 1: a zero-length arc with cap='round' still paints a
        // rounded sliver because the cap extends past the endpoints. Skip the
        // stroke entirely — the background was already drawn by _drawShell.
        if (middle <= start) return;

        this._context.lineCap = this.cap;
        this._context.lineWidth = this.thick;

        this._context.beginPath();
        this._context.strokeStyle = color;
        this._context.arc(center.x, center.y, radius, start, middle, false);
        this._context.stroke();

    }

    /**
     * Issue #127: draw a single rounded "end cap" at either edge of the
     * thresholded background. Strokes a near-zero-length arc with
     * `lineCap='round'` so only the cap is rendered. `which='start'` rounds
     * the leading edge of the first range; `which='end'` rounds the
     * trailing edge of the last range.
     *
     * `lineCap`, `lineWidth`, and globalAlpha bookkeeping are the caller's
     * responsibility; this method only touches `strokeStyle`, `globalAlpha`,
     * the path, and `stroke()`.
     */
    private _drawThresholdEndCap(
        cx: number,
        cy: number,
        radius: number,
        range: { color?: string; backgroundColor?: string; bgOpacity?: number; start: number; end: number },
        which: 'start' | 'end'
    ) {
        const eps = 0.0001;
        const angle = which === 'start'
            ? this._getDisplacement(range.start)
            : this._getDisplacement(range.end);
        // Tiny arc: start cap protrudes back past `angle`, end cap protrudes
        // forward. Either way the cap is what's visible.
        const a0 = which === 'start' ? angle : angle - eps;
        const a1 = which === 'start' ? angle + eps : angle;

        this._context.beginPath();
        this._context.strokeStyle = range.backgroundColor
            ? range.backgroundColor
            : (range.bgOpacity ? range.color : this.backgroundColor);
        if (range.bgOpacity !== undefined && range.bgOpacity !== null) {
            this._context.globalAlpha = range.bgOpacity;
        }
        this._context.arc(cx, cy, radius, a0, a1, false);
        this._context.stroke();
        this._context.globalAlpha = 1;
    }

    private _addMarker(angle,color,label?,type?,len?,font?,labelColor?) {

        const rad = angle * Math.PI / 180;

        const offset = 2;

        if (!len) len = 8;

        if (!type) type = 'line';

        const center = this._getCenter(),
            radius = this._getRadius();

        const x =  (radius + this.thick/2 + offset) * Math.cos(rad) + center.x;
        const y =  (radius + this.thick/2 + offset) * Math.sin(rad) + center.y;
        const x2 = (radius + this.thick/2 + offset + len) * Math.cos(rad) + center.x;
        const y2= (radius + this.thick/2 + offset + len) * Math.sin(rad) + center.y;

        if (type == 'triangle') {

            //Draw the triangle marker
            this._context.beginPath();
            this._context.strokeStyle = color;
            this._context.moveTo(x,y);

            this._context.lineWidth = 1;

            let a2 = angle - 45;
            let a3 = angle + 45;

            if (a2 < 0) a2 += 360;
            if (a2 > 360) a2 -= 360;

            if (a3 < 0) a3 += 360;
            if (a3 > 360) a3 -= 360;

            const rad2 = a2 * Math.PI / 180;
            const x3 =  len * Math.cos(rad2) + x;
            const y3 =  len * Math.sin(rad2) + y;
            this._context.lineTo(x3,y3);

            const rad3 = a3 * Math.PI / 180;
            const x4 =  len * Math.cos(rad3) + x;
            const y4 =  len * Math.sin(rad3) + y;

            this._context.lineTo(x4,y4);
            this._context.lineTo(x,y);

            this._context.closePath();
            this._context.stroke();

            this._context.fillStyle = color;
            this._context.fill();

        } else { //line
            this._context.beginPath();
            this._context.lineWidth = .5;
            this._context.strokeStyle = color;

            this._context.moveTo(x,y);
            this._context.lineTo(x2,y2);

            this._context.closePath();
            this._context.stroke();
        }

        if (label) {
            this._context.save();
            this._context.translate(x2, y2);
            this._context.rotate((angle + 90) * (Math.PI / 180));
            this._context.textAlign = "center";
            this._context.font = (font) ? font : '13px Arial';
            // Issue #123 / #145: set fillStyle explicitly so the label is
            // visible on dark themes and doesn't inherit a stale value from
            // a previously drawn marker. Defaults to the marker color.
            this._context.fillStyle = labelColor ?? color ?? '#000';
            this._context.fillText(label,0,-3);
            this._context.restore();
        }

    }

    private _clear() {
        if (!this._context) return;
        // Clear the entire backing store regardless of any user-space transform
        // (e.g. ctx.scale(dpr, dpr) for high-DPR displays).
        const canvas = this._canvas?.nativeElement as HTMLCanvasElement | undefined;
        if (canvas) {
            // clearRect() honors the current transform, so temporarily reset it;
            // with dpr < 1, clearing in scaled coordinates leaves edge strips.
            this._context.save();
            this._context.setTransform(1, 0, 0, 1, 0, 0);
            this._context.clearRect(0, 0, canvas.width, canvas.height);
            this._context.restore();
        } else {
            this._context.clearRect(0, 0, this._getWidth(), this._getHeight());
        }
    }

    private _getWidth() {
        return this.size;
    }

    private _getHeight() {
        return this.size;
    }

    // canvas height will be shorter for type 'semi' and 'arch'
    private _getCanvasHeight() {
        return (this.type == 'arch' || this.type == 'semi')
            ? 0.85 * this._getHeight()
            : this._getHeight();
    }

    private _getRadius() {
        const center = this._getCenter();
        let rad = center.x - this.thick;
        if (this._margin > 0) rad -= this._margin;
        return rad;
    }

    private _getCenter() {
        const x = this._getWidth() / 2,
            y = this._getHeight() / 2;
        return { x, y };
    }

    private _init() {
        this._context = (this._canvas.nativeElement as HTMLCanvasElement).getContext('2d');
        this._initialized = true;
        this._updateSize();
        this._create();
    }

    private _destroy() {
        if (this._animationRequestID) {
            window.cancelAnimationFrame(this._animationRequestID);
            this._animationRequestID = 0;
        }
        // Issue #87: tolerate _destroy being called before _init has run
        // (e.g. component destroyed before ngAfterViewInit) and being called
        // multiple times. _clear is null-guarded above; just skip if there's
        // no context to clear.
        if (this._context) {
            this._clear();
            this._context = null;
        }
        this._initialized = false;
    }

    private _getForegroundColorByRange(value): string | CanvasGradient {

        const gradient = this._getForegroundGradient();
        if (gradient) return gradient;
        const thresh = this._getThresholdMatchForValue(value);
        return thresh && thresh.color ? thresh.color : this.foregroundColor;
    }

    /**
     * Issue #61: build a conic gradient from the threshold colors, with each
     * color stop placed at its threshold key on the scale. The stops don't
     * depend on the current value. Returns null when the gradient is off,
     * there are fewer than two colored thresholds, or it can't be built, so
     * the caller falls back to the regular per-threshold color.
     */
    private _getForegroundGradient(): CanvasGradient | null {
        if (!this.foregroundGradient) return null;

        const min = this.min;
        const range = this.max - min;
        if (!(range > 0)) return null;

        const thresholds = this.thresholds || {};
        const stops = Object.keys(thresholds)
            .filter((k) => isNumber(k) && thresholds[k] && thresholds[k].color)
            .map((k) => ({ value: clamp(Number(k), min, this.max), color: thresholds[k].color }))
            .sort((a, b) => a.value - b.value);
        if (stops.length < 2) return null;

        const ctx = this._context;
        // Older browsers without conic gradients keep the per-threshold colors.
        if (!ctx || typeof ctx.createConicGradient !== 'function') return null;

        const bounds = this._getBounds(this.type);
        const center = this._getCenter();
        const radius = this._getRadius();
        const turn = 2 * Math.PI;
        const sweep = bounds.tail - bounds.head;
        // A round cap protrudes half a line-width before the start of the
        // arc. Begin the gradient that much earlier so the cap gets the first
        // color instead of wrapping around to the last one. A full circle has
        // no gap to borrow from.
        const lead = (sweep < turn && radius > 0)
            ? Math.min((this.thick / 2) / radius, (turn - sweep) / 2)
            : 0;

        try {
            const gradient = ctx.createConicGradient(bounds.head - lead, center.x, center.y);
            // Below the first threshold the bar uses the first color.
            gradient.addColorStop(0, stops[0].color);
            for (const s of stops) {
                gradient.addColorStop((lead + sweep * (s.value - min) / range) / turn, s.color);
            }
            return gradient;
        } catch {
            // addColorStop throws on an unparsable color string.
            return null;
        }
    }

    private _getThresholdMatchForValue(value) {
        const match = Object.keys(this.thresholds)
            .filter((item) => isNumber(item) && Number(item) <= value)
            .sort((a, b) => Number(a) - Number(b))
            .reverse()[0];

        if (match !== undefined) {
            const thresh = this.thresholds[match];
            const t = {
                color:thresh.color,
                backgroundColor:thresh.backgroundColor,
                bgOpacity: thresh.bgOpacity,
                start:Number(match),
                end:this._getNextThreshold(Number(match))
            };
            return t;
        }
    }

    private _getNextThreshold(value) :number {
        const match = Object.keys(this.thresholds)
            .filter((item) => isNumber(item) && Number(item) > value)
            .sort((a, b) => Number(a) - Number(b))

        if (match && match[0] !== undefined) {
            return Number(match[0]);
        } else {
            return this.max;
        }
    }

    private _getBackgroundColorRanges() {

        const ranges = [];
        let i = this.min;
        let thresh = this._getThresholdMatchForValue(i);
        while (thresh && i < this.max) {
            ranges.push({
                start: thresh.start,
                end: thresh.end,
                color: thresh.color,
                backgroundColor: thresh.backgroundColor,
                bgOpacity: thresh.bgOpacity
            });
            i = thresh.end;
            thresh = this._getThresholdMatchForValue(i);
        }

        return ranges;
    }
    private _getDisplacement(v:number) {
        const  type = this.type,
            bounds = this._getBounds(type),
            min = this.min,
            max = this.max,
            start = bounds.head,
            value = clamp(v, this.min, this.max),
            unit = (bounds.tail - bounds.head) / (max - min),
            displacement = unit * (value - min);

        return start + displacement;

    }

    private _create(nv?: number, ov?: number) {
        const type = this.type;
        const bounds = this._getBounds(type);
        const duration = this.duration;
        const min = this.min;
        const max = this.max;
        const value = clamp(this.value, min, max);
        // Issue #150 Bug 2: defensively clamp `ov` so a value left over from a
        // wider (min, max) regime can't push previousProgress past the bounds.
        if (ov !== undefined) {
            ov = clamp(ov, min, max);
        }
        const start = bounds.head;
        const unit = (bounds.tail - bounds.head) / (max - min);
        let displacement = unit * (value - min);
        const tail = bounds.tail;
        const color = this._getForegroundColorByRange(value);
        let startTime;

        if (this._animationRequestID) {
            window.cancelAnimationFrame(this._animationRequestID);
        }

        const animate = (timestamp: number) => {
            timestamp = timestamp || new Date().getTime();
            const runtime = timestamp - startTime;
            const progress = Math.min(runtime / duration, 1);
            const previousProgress = ov ? (ov - min) * unit : 0;
            const middle = start + previousProgress + displacement * progress;
            this._drawShell(start, middle, tail, color);
            if (this._animationRequestID && (runtime < duration)) {
                this._animationRequestID = window.requestAnimationFrame((ts) => animate(ts));
            } else {
                window.cancelAnimationFrame(this._animationRequestID);
            }
        };

        if (this._animate) {
            if (nv !== undefined && ov !== undefined && ov !== 0) {
                displacement = unit * nv - unit * ov;
            }
            this._animationRequestID = window.requestAnimationFrame((timestamp) => {
                startTime = timestamp || new Date().getTime();
                animate(startTime);
            });
        } else {
            this._drawShell(start, start + displacement, tail, color);
        }
    }

    private _drawMarkersAndTicks() {
        /*
         * example:
        this.markers = {
            '-10': {
                color: '#555',
                size: 5,
                label: '-10',
                font: '11px verdana',
                type: 'line',
            },
            '10': {
                color: '#555',
                size: 5,
                label: '10',
                font: '11px verdana',
                type: 'line',
            },
            '20': {
                color: '#555',
                size: 5,
                label: '20',
                type: 'line',
            },
        };
        */
        if (this.markers) {
            const bounds = this._getBounds(this.type);
            const degrees = (bounds.end - bounds.start);
            const perD =  degrees / (this.max - this.min);
            for (const mv in this.markers) {
                const n = Number(mv) - this.min;
                const angle = bounds.start + n * perD;
                const m = this.markers[mv];
                this._addMarker(angle,m.color,m.label,m.type,m.size,m.font,m.labelColor);
            }
        }
    }

    private _update(nv: number, ov: number) {
        this._clear();
        this._create(nv, ov);
    }

    /**
     * Synchronous repaint at the current value. Used by ngOnChanges for
     * color / threshold / marker changes (#97, #151) so theme switches don't
     * re-run the entry animation.
     */
    private _redraw() {
        const type = this.type;
        const bounds = this._getBounds(type);
        const min = this.min;
        const max = this.max;
        const value = clamp(this.value, min, max);
        const start = bounds.head;
        const unit = (bounds.tail - bounds.head) / (max - min);
        const displacement = unit * (value - min);
        const tail = bounds.tail;
        const color = this._getForegroundColorByRange(value);
        if (this._animationRequestID) {
            window.cancelAnimationFrame(this._animationRequestID);
            this._animationRequestID = 0;
        }
        this._clear();
        this._drawShell(start, start + displacement, tail, color);
    }

}
