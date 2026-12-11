Pod::Spec.new do |s|
  s.name = 'SchoolFlowDevice'
  s.version = '0.2.0'
  s.summary = 'Private on-device SchoolFlow document processing'
  s.description = 'Apple Vision, bounded PDFKit, app-private capture and an encrypted device-only vault.'
  s.license = { :type => 'Proprietary' }
  s.author = 'ShijimiWORKs'
  s.homepage = 'https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow'
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { :git => s.homepage }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Vision', 'PDFKit', 'UIKit', 'Security', 'CryptoKit', 'ImageIO'
  s.source_files = '**/*.{h,m,swift}'
  s.resource_bundles = { 'SchoolFlowDeviceSamples' => ['Resources/schoolflow-test/*'] }
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
