using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace desktop_app
{
    internal sealed class MasterVolumeSlider : Control
    {
        private const int ThumbDiameter = 10;
        private const int TrackHeight = 4;
        private const int HorizontalPadding = 6;

        private int _value = 100;
        private bool _isMuted;
        private bool _isDragging;

        public event EventHandler? ValueChanged;
        public event EventHandler? ValueCommitted;

        public MasterVolumeSlider()
        {
            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw |
                ControlStyles.SupportsTransparentBackColor |
                ControlStyles.UserPaint,
                true);

            Size = new Size(78, 26);
            Cursor = Cursors.Hand;
            BackColor = Color.Transparent;
        }

        public int Value
        {
            get => _value;
            set
            {
                int clamped = Math.Clamp(value, 0, 100);
                if (_value != clamped)
                {
                    _value = clamped;
                    Invalidate();
                }
            }
        }

        public bool IsMuted
        {
            get => _isMuted;
            set
            {
                if (_isMuted != value)
                {
                    _isMuted = value;
                    Invalidate();
                }
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);

            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;

            int trackLeft = HorizontalPadding;
            int trackWidth = Math.Max(1, Width - HorizontalPadding * 2);
            int trackTop = (Height - TrackHeight) / 2;

            var trackRect = new RectangleF(trackLeft, trackTop, trackWidth, TrackHeight);
            using (GraphicsPath trackPath = CreateRoundedRectPath(trackRect, TrackHeight / 2f))
            using (var trackBrush = new SolidBrush(Color.FromArgb(51, 65, 85)))
            {
                g.FillPath(trackBrush, trackPath);
            }

            float ratio = _value / 100f;
            float fillWidth = trackWidth * ratio;
            bool active = !_isMuted && _value > 0;
            Color accentColor = active
                ? Color.FromArgb(56, 189, 248)
                : Color.FromArgb(100, 116, 139);

            if (fillWidth > 0.5f)
            {
                var fillRect = new RectangleF(trackLeft, trackTop, Math.Max(TrackHeight, fillWidth), TrackHeight);
                if (fillRect.Right > trackRect.Right)
                {
                    fillRect.Width = trackRect.Right - fillRect.Left;
                }

                using GraphicsPath fillPath = CreateRoundedRectPath(fillRect, TrackHeight / 2f);
                using var fillBrush = new SolidBrush(accentColor);
                g.FillPath(fillBrush, fillPath);
            }

            float thumbCenterX = trackLeft + fillWidth;
            float thumbCenterY = Height / 2f;
            var thumbRect = new RectangleF(
                thumbCenterX - ThumbDiameter / 2f,
                thumbCenterY - ThumbDiameter / 2f,
                ThumbDiameter,
                ThumbDiameter);

            using (var thumbBrush = new SolidBrush(Color.FromArgb(248, 250, 252)))
            using (var thumbPen = new Pen(active ? Color.FromArgb(14, 165, 233) : Color.FromArgb(100, 116, 139), 1.5f))
            {
                g.FillEllipse(thumbBrush, thumbRect);
                g.DrawEllipse(thumbPen, thumbRect);
            }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left)
            {
                return;
            }

            _isDragging = true;
            Capture = true;
            UpdateValueFromMouseX(e.X);
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            if (_isDragging)
            {
                UpdateValueFromMouseX(e.X);
            }
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (!_isDragging)
            {
                return;
            }

            _isDragging = false;
            Capture = false;
            ValueCommitted?.Invoke(this, EventArgs.Empty);
        }

        protected override void OnMouseWheel(MouseEventArgs e)
        {
            base.OnMouseWheel(e);
            int delta = e.Delta > 0 ? 5 : -5;
            int next = Math.Clamp(_value + delta, 0, 100);
            if (next != _value)
            {
                _value = next;
                Invalidate();
                ValueChanged?.Invoke(this, EventArgs.Empty);
                ValueCommitted?.Invoke(this, EventArgs.Empty);
            }
        }

        private void UpdateValueFromMouseX(int mouseX)
        {
            int trackLeft = HorizontalPadding;
            int trackWidth = Math.Max(1, Width - HorizontalPadding * 2);
            float ratio = Math.Clamp((mouseX - trackLeft) / (float)trackWidth, 0f, 1f);
            int next = (int)Math.Round(ratio * 100f);

            if (next != _value)
            {
                _value = next;
                Invalidate();
                ValueChanged?.Invoke(this, EventArgs.Empty);
            }
        }

        private static GraphicsPath CreateRoundedRectPath(RectangleF rect, float radius)
        {
            float diameter = Math.Min(radius * 2f, Math.Min(rect.Width, rect.Height));
            var path = new GraphicsPath();
            if (diameter <= 0.1f)
            {
                path.AddRectangle(rect);
                return path;
            }

            path.AddArc(rect.X, rect.Y, diameter, diameter, 180, 90);
            path.AddArc(rect.Right - diameter, rect.Y, diameter, diameter, 270, 90);
            path.AddArc(rect.Right - diameter, rect.Bottom - diameter, diameter, diameter, 0, 90);
            path.AddArc(rect.X, rect.Bottom - diameter, diameter, diameter, 90, 90);
            path.CloseFigure();
            return path;
        }
    }
}
