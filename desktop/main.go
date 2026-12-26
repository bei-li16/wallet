package main

import (
	"context"
	"embed"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"unicode/utf8"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows/registry"
)

//go:embed all:frontend/dist
var assets embed.FS

// App 暴露给前端的原生能力（通过 window.go.main.App 调用）
type App struct {
	ctx context.Context
	// allowExit：前端已处理退出询问（同步/放弃），允许真正退出
	allowExit atomic.Bool
	// unsavedChanges：前端标记的存在未同步 CSV 的数据变动
	unsavedChanges atomic.Bool
	fileMu         sync.Mutex
}

func NewApp() *App {
	return &App{}
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}

// SetUnsynced 前端在数据变动/完成同步后调用，维护"是否有未同步修改"标记
func (a *App) SetUnsynced(dirty bool) {
	a.unsavedChanges.Store(dirty)
}

// ResolveExit 前端在用户对退出弹窗做出选择后调用，放行退出
func (a *App) ResolveExit() {
	a.allowExit.Store(true)
	wruntime.Quit(a.ctx)
}

// shouldAskExit 是否需要弹窗询问（干净状态或已放行则直接退出）
func (a *App) shouldAskExit() bool {
	return !a.allowExit.Load() && a.unsavedChanges.Load()
}

// beforeClose 拦截窗口关闭：有未同步修改时阻止关闭并发事件让前端弹窗询问
func (a *App) beforeClose(ctx context.Context) bool {
	if !a.shouldAskExit() {
		return false // 允许关闭
	}
	wruntime.EventsEmit(ctx, "ask-before-exit")
	return true // 阻止本次关闭，等待前端 ResolveExit
}

// PickSaveCsv 原生"另存为"对话框；取消返回 ""
func (a *App) PickSaveCsv(defaultName string) (string, error) {
	if strings.TrimSpace(defaultName) == "" {
		defaultName = "wallet-expenses.csv"
	}
	path, err := wruntime.SaveFileDialog(a.ctx, wruntime.SaveDialogOptions{
		DefaultFilename: defaultName,
		Filters: []wruntime.FileFilter{
			{DisplayName: "CSV 文件 (*.csv)", Pattern: "*.csv"},
		},
	})
	if err != nil {
		return "", err
	}
	return path, nil
}

// PickOpenCsv 原生"打开文件"对话框；取消返回 ""
func (a *App) PickOpenCsv() (string, error) {
	return wruntime.OpenFileDialog(a.ctx, wruntime.OpenDialogOptions{
		Filters: []wruntime.FileFilter{
			{DisplayName: "CSV 文件 (*.csv)", Pattern: "*.csv"},
		},
	})
}

const maxCsvBytes = 50 << 20

// ReadTextFile 限制桥上传输的体积，拒绝有损的编码转换。
func (a *App) ReadTextFile(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("读取文件失败: %w", err)
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxCsvBytes+1))
	if err != nil {
		return "", fmt.Errorf("读取文件失败: %w", err)
	}
	if len(b) > maxCsvBytes {
		return "", fmt.Errorf("CSV 文件超过 50 MB")
	}
	if !utf8.Valid(b) {
		return "", fmt.Errorf("请将 CSV 另存为 UTF-8 再导入")
	}
	return string(b), nil
}

// CsvVersion 检测 Excel 等外部工具的常见修改。缺失文件也有独立标识。
func (a *App) CsvVersion(path string) (string, error) {
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return "missing", nil
	}
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("请选择常规文件，不能写入目录或符号链接")
	}
	return fmt.Sprintf("%d-%d", info.ModTime().UnixNano(), info.Size()), nil
}

// WriteTextFile 保留原文件桥，用同目录临时文件替代直接截断。
func (a *App) WriteTextFile(path string, content string) error {
	_, err := a.WriteCsvIfUnchanged(path, content, "")
	return err
}

// WriteCsvIfUnchanged 写入前和替换前均核对版本，失败时保留原文件。
func (a *App) WriteCsvIfUnchanged(path, content, expected string) (string, error) {
	a.fileMu.Lock()
	defer a.fileMu.Unlock()
	if strings.TrimSpace(path) == "" {
		return "", fmt.Errorf("文件路径为空")
	}
	if len(content) > maxCsvBytes {
		return "", fmt.Errorf("CSV 文件超过 50 MB")
	}
	version, err := a.CsvVersion(path)
	if err != nil {
		return "", err
	}
	if expected != "" && version != expected {
		return "", fmt.Errorf("文件已在外部更改，请重新核对")
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".wallet-*.tmp")
	if err != nil {
		return "", fmt.Errorf("创建临时文件失败: %w", err)
	}
	defer os.Remove(f.Name())
	_, err = f.WriteString(content)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return "", fmt.Errorf("写入文件失败: %w", err)
	}
	if current, err := a.CsvVersion(path); err != nil || current != version {
		return "", fmt.Errorf("写入期间文件已更改或无法读取，请重新核对")
	}
	if err := os.Rename(f.Name(), path); err != nil {
		return "", fmt.Errorf("替换失败，请检查文件是否被占用: %w", err)
	}
	return a.CsvVersion(path)
}

// RevealInExplorer 在资源管理器中定位文件
func (a *App) RevealInExplorer(path string) error {
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		return exec.Command("explorer", "/select,", abs).Start()
	}
	return exec.Command("explorer", filepath.Dir(abs)).Start()
}

// DefaultCsvPath 返回建议的默认同步文件路径（系统文档目录下）
func (a *App) DefaultCsvPath() (string, error) {
	dir, err := documentsDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "wallet-expenses.csv"), nil
}

// documentsDir 读取注册表中"文档"文件夹的实际位置（可能被用户重定向），失败时回退 %USERPROFILE%\Documents
func documentsDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	k, err := registry.OpenKey(
		registry.CURRENT_USER,
		`Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders`,
		registry.QUERY_VALUE,
	)
	if err == nil {
		defer k.Close()
		v, _, err := k.GetStringValue("Personal")
		if err == nil && v != "" {
			v = strings.ReplaceAll(v, "%USERPROFILE%", home)
			v = strings.ReplaceAll(v, "%HOMEDRIVE%%HOMEPATH%", home)
			if st, statErr := os.Stat(v); statErr == nil && st.IsDir() {
				return v, nil
			}
		}
	}
	return filepath.Join(home, "Documents"), nil
}

func main() {
	app := NewApp()

	err := wails.Run(&options.App{
		Title:     "Wallet 记账本",
		Width:     1100,
		Height:    780,
		MinWidth:  860,
		MinHeight: 600,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		BackgroundColour: &options.RGBA{R: 15, G: 23, B: 42, A: 255}, // #0f172a
		OnStartup:        app.startup,
		OnBeforeClose:    app.beforeClose,
		Bind:             []interface{}{app},
		Windows: &windows.Options{
			WebviewIsTransparent: false,
			WindowIsTranslucent:  false,
			Theme:                windows.Dark,
		},
	})
	if err != nil {
		println("启动失败:", err.Error())
	}
}
