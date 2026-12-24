param(
    [ValidateSet("backup", "harvest", "train", "bake", "verify", "all", "rollback")]
    [string]$Mode = "all",
    [string]$Writer = "w4",
    [int]$Steps = 2000,
    [int]$TrainBatch = 4,
    [int]$BakeBatch = 8
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PyDir = Join-Path $ScriptDir "scripts"

Write-Host "=== WBreeze v1.29 全页逐字学习与 LoRA 微调管线 ===" -ForegroundColor Cyan
Write-Host "Mode=$Mode | Writer=$Writer | Steps=$Steps"

function Run-Step([string]$Title, [string[]]$CmdArgs) {
    Write-Host "`n>>> $Title" -ForegroundColor Yellow
    & python @CmdArgs
    if ($LASTEXITCODE -ne 0) {
        throw "步骤失败 ($LASTEXITCODE): $Title"
    }
}

if ($Mode -eq "backup" -or $Mode -eq "all") {
    Run-Step "Step 0: 备份 v1.28 安全底牌" @("$PyDir\step4_verify_and_integrate.py", "--action", "backup")
}

if ($Mode -eq "harvest" -or $Mode -eq "all") {
    Run-Step "Step 1: 全页去横线 + 智能切字 + 五重防坏字闸 + 单字回环 OCR 收割" @(
        "$PyDir\step1_page_char_harvest.py",
        "--writer", $Writer,
        "--all-pages",
        "--verify-single"
    )
    Write-Host "请优先查看目检拼图: handing\_corpus_cache\_preview\v129-contact-sheet-$Writer.png" -ForegroundColor Green
}

if ($Mode -eq "train" -or $Mode -eq "all") {
    Run-Step "Step 2: FontDiffuser LoRA 个人真迹微调 (RTX 4060 8GB)" @(
        "$PyDir\step2_finetune_fontdiffuser_lora.py",
        "--writer", $Writer,
        "--steps", "$Steps",
        "--batch-size", "$TrainBatch"
    )
}

if ($Mode -eq "bake" -or $Mode -eq "all") {
    Run-Step "Step 3: 微调后全量 3,755 字烘焙 + 安全真迹融合 + 编译 .woff/.woff2" @(
        "$PyDir\step3_bake_finetuned_font.py",
        "--writer", $Writer,
        "--batch-size", "$BakeBatch",
        "--merge-verified-real"
    )
}

if ($Mode -eq "verify" -or $Mode -eq "all") {
    Run-Step "Step 4: 单测 + 双构建 + 20,902 字坏字扫描 + 像素贴线验收" @(
        "$PyDir\step4_verify_and_integrate.py",
        "--action", "verify"
    )
}

if ($Mode -eq "rollback") {
    Run-Step "一键回滚至 v1.28 安全保底版" @("$PyDir\step4_verify_and_integrate.py", "--action", "rollback")
}

Write-Host "`n=== 完成！ ===" -ForegroundColor Green
